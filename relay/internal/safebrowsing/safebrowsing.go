// Package safebrowsing proxies Google Safe Browsing reputation lookups for STIQ clients.
//
// A client about to open a link canonicalizes + hashes it locally and sends ONLY the 4-byte
// URL-hash prefixes here (POST /safebrowsing, JSON {"prefixes":["aabbccdd",...]}). The relay holds
// the Google API key (so it can't be extracted from the app) and forwards the prefixes to Google's
// v4 fullHashes:find endpoint, returning the full threat hashes Google flagged. The client does the
// final full-hash match locally — so neither Google nor the relay ever sees the URL, only opaque
// prefixes. The Google call egresses through Tor's SOCKS port, so it isn't tied to the box's IP.
package safebrowsing

import (
	"bytes"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"sync"
	"time"
)

// googleEndpoint is the v4 fullHashes:find URL (the API key is appended as a query param).
const googleEndpoint = "https://safebrowsing.googleapis.com/v4/fullHashes:find"

var threatTypes = []string{"MALWARE", "SOCIAL_ENGINEERING", "UNWANTED_SOFTWARE", "POTENTIALLY_HARMFUL_APPLICATION"}

// Service handles POST /safebrowsing. Endpoint and Client are injectable for tests; New wires the
// production Google endpoint and a Tor-SOCKS-backed HTTP client. The API key is guarded by a mutex
// so it can be hot-swapped at runtime (SetKey) when the organizer dashboard rewrites config.json —
// no relay restart. An empty key means the feature is disabled (ServeHTTP returns 503).
type Service struct {
	mu       sync.RWMutex
	APIKey   string
	Endpoint string
	Client   *http.Client
}

// SetKey swaps the Google API key at runtime (called by the config watcher on config.json change).
func (s *Service) SetKey(k string) {
	s.mu.Lock()
	s.APIKey = k
	s.mu.Unlock()
}

func (s *Service) key() string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.APIKey
}

// New builds a Service that reaches Google through the Tor SOCKS proxy at socksAddr (e.g.
// "127.0.0.1:9050"). If socksAddr is empty it dials directly (only useful where the box has
// clearnet — normally it does not, so a SOCKS port must be configured).
func New(apiKey, socksAddr string) *Service {
	transport := &http.Transport{}
	if socksAddr != "" {
		transport.DialContext = socksDialer(socksAddr)
	}
	return &Service{
		APIKey:   apiKey,
		Endpoint: googleEndpoint,
		Client:   &http.Client{Transport: transport, Timeout: 12 * time.Second},
	}
}

type clientRequest struct {
	Prefixes []string `json:"prefixes"`
}

type clientMatch struct {
	Hash       string `json:"hash"`
	ThreatType string `json:"threatType,omitempty"`
}

type clientResponse struct {
	Matches []clientMatch `json:"matches"`
}

// Google v4 fullHashes:find request/response shapes.
type googleThreatEntry struct {
	Hash string `json:"hash"`
}
type googleRequest struct {
	Client struct {
		ClientID      string `json:"clientId"`
		ClientVersion string `json:"clientVersion"`
	} `json:"client"`
	ThreatInfo struct {
		ThreatTypes      []string            `json:"threatTypes"`
		PlatformTypes    []string            `json:"platformTypes"`
		ThreatEntryTypes []string            `json:"threatEntryTypes"`
		ThreatEntries    []googleThreatEntry `json:"threatEntries"`
	} `json:"threatInfo"`
}
type googleResponse struct {
	Matches []struct {
		ThreatType string `json:"threatType"`
		Threat     struct {
			Hash string `json:"hash"`
		} `json:"threat"`
	} `json:"matches"`
}

func (s *Service) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "POST only", http.StatusMethodNotAllowed)
		return
	}
	if s.key() == "" {
		// No API key configured → feature disabled. 503 so the client treats it as "not checked"
		// and fails open, rather than a false "clean" verdict.
		http.Error(w, "safe browsing not configured", http.StatusServiceUnavailable)
		return
	}
	var req clientRequest
	if err := json.NewDecoder(io.LimitReader(r.Body, 64*1024)).Decode(&req); err != nil {
		http.Error(w, "bad request", http.StatusBadRequest)
		return
	}
	if len(req.Prefixes) == 0 || len(req.Prefixes) > 64 {
		// Empty or absurd batch: nothing to check / refuse oversize.
		writeJSON(w, clientResponse{Matches: []clientMatch{}})
		return
	}

	// Hex prefixes → base64 threat entries (Google wants base64 of the raw prefix bytes).
	entries := make([]googleThreatEntry, 0, len(req.Prefixes))
	for _, p := range req.Prefixes {
		raw, err := hex.DecodeString(p)
		if err != nil || len(raw) == 0 || len(raw) > 32 {
			continue
		}
		entries = append(entries, googleThreatEntry{Hash: base64.StdEncoding.EncodeToString(raw)})
	}
	if len(entries) == 0 {
		writeJSON(w, clientResponse{Matches: []clientMatch{}})
		return
	}

	matches, err := s.queryGoogle(entries)
	if err != nil {
		// Upstream failure → 502 so the client fails OPEN (treats it as "not checked"), rather
		// than a false "clean" verdict.
		http.Error(w, "upstream unavailable", http.StatusBadGateway)
		return
	}
	writeJSON(w, clientResponse{Matches: matches})
}

func (s *Service) queryGoogle(entries []googleThreatEntry) ([]clientMatch, error) {
	var greq googleRequest
	greq.Client.ClientID = "stiq-relay"
	greq.Client.ClientVersion = "1.0.0"
	greq.ThreatInfo.ThreatTypes = threatTypes
	greq.ThreatInfo.PlatformTypes = []string{"ANY_PLATFORM"}
	greq.ThreatInfo.ThreatEntryTypes = []string{"URL"}
	greq.ThreatInfo.ThreatEntries = entries

	body, err := json.Marshal(greq)
	if err != nil {
		return nil, err
	}
	httpReq, err := http.NewRequest(http.MethodPost, s.Endpoint+"?key="+s.key(), bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	httpReq.Header.Set("Content-Type", "application/json")

	resp, err := s.Client.Do(httpReq)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, errUpstream(resp.StatusCode)
	}
	var gresp googleResponse
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&gresp); err != nil {
		return nil, err
	}

	out := make([]clientMatch, 0, len(gresp.Matches))
	for _, m := range gresp.Matches {
		raw, err := base64.StdEncoding.DecodeString(m.Threat.Hash)
		if err != nil {
			continue
		}
		out = append(out, clientMatch{Hash: hex.EncodeToString(raw), ThreatType: m.ThreatType})
	}
	return out, nil
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(v)
}

type upstreamError int

func (e upstreamError) Error() string { return "safebrowsing: upstream status " + itoa(int(e)) }
func errUpstream(code int) error      { return upstreamError(code) }

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var b [12]byte
	i := len(b)
	neg := n < 0
	if neg {
		n = -n
	}
	for n > 0 {
		i--
		b[i] = byte('0' + n%10)
		n /= 10
	}
	if neg {
		i--
		b[i] = '-'
	}
	return string(b[i:])
}
