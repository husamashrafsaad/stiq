// Command organizer is the organizer's local web dashboard (PLAN.md §3.3).
//
// It loads the issuer RSA private key and serves a dashboard at http://localhost:7654
// where the organizer can generate invite codes and sign member request codes.
//
//	organizer --key issuer_private.pem [--port 7654]
package main

import (
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/subtle"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"flag"
	"fmt"
	"log"
	"math/big"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/stiq/relay/internal/membership"
)

// persistFile is the path to the JSON state file (set in main).
var persistFile string

// persistStore is the serialised shape written to disk.
type persistStore struct {
	Invites []InviteEntry `json:"invites"`
	SignLog []SignEntry   `json:"signingLog"`
}

// loadState reads the JSON state file into the global slices. Non-fatal on missing/corrupt file.
func loadState() {
	data, err := os.ReadFile(persistFile)
	if err != nil {
		if !os.IsNotExist(err) {
			log.Printf("organizer: state load warning: %v (starting with empty state)", err)
		}
		return
	}
	var s persistStore
	if err := json.Unmarshal(data, &s); err != nil {
		log.Printf("organizer: state parse warning: %v (starting with empty state)", err)
		return
	}
	mu.Lock()
	invites = s.Invites
	siglog = s.SignLog
	mu.Unlock()
	log.Printf("organizer: loaded %d invite(s) and %d signing record(s) from %s", len(invites), len(siglog), persistFile)
}

// saveState writes the current state to disk atomically (write-then-rename).
// Caller must hold mu.
func saveState() {
	s := persistStore{Invites: invites, SignLog: siglog}
	data, err := json.MarshalIndent(s, "", "  ")
	if err != nil {
		log.Printf("organizer: state marshal error: %v", err)
		return
	}
	tmp := persistFile + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		log.Printf("organizer: state write error: %v", err)
		return
	}
	if err := os.Rename(tmp, persistFile); err != nil {
		log.Printf("organizer: state rename error: %v", err)
	}
}

// ── state ──────────────────────────────────────────────────────────────────

type InviteEntry struct {
	Code      string `json:"code"`
	CreatedAt string `json:"created_at"`
	Used      bool   `json:"used"`
	// RequestHash is the sha256 of the blinded credential request that consumed this invite. It makes
	// signing idempotent: retrying the exact request re-signs (deterministically) without minting a
	// second credential, while a DIFFERENT request against a used invite is refused. (finding #14)
	RequestHash string `json:"request_hash,omitempty"`
}

type SignEntry struct {
	At       string `json:"at"`
	ReqSnip  string `json:"req_snip"`
	RespSnip string `json:"resp_snip"`
}

var (
	mu      sync.Mutex
	invites []InviteEntry
	siglog  []SignEntry
	issuer  *membership.Issuer
)

const (
	reqPrefix  = "stiq:cred-req:1;"
	respPrefix = "stiq:cred-resp:1;"
)

// ── invite code generation ─────────────────────────────────────────────────

func genInviteCode() string {
	const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
	buf := make([]byte, 8)
	for i := range buf {
		n, _ := rand.Int(rand.Reader, big.NewInt(int64(len(alphabet))))
		buf[i] = alphabet[n.Int64()]
	}
	return fmt.Sprintf("STIQ-%s-%s", string(buf[:4]), string(buf[4:]))
}

// ── HTTP handlers ──────────────────────────────────────────────────────────

func jsonOK(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(v)
}

func jsonErr(w http.ResponseWriter, code int, msg string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(map[string]string{"error": msg})
}

func handleInvites(w http.ResponseWriter, r *http.Request) {
	mu.Lock()
	defer mu.Unlock()
	if r.Method == http.MethodPost {
		entry := InviteEntry{
			Code:      genInviteCode(),
			CreatedAt: time.Now().Format("2006-01-02 15:04:05"),
		}
		invites = append([]InviteEntry{entry}, invites...)
		saveState()
		jsonOK(w, entry)
		return
	}
	jsonOK(w, invites)
}

// signLimiter bounds how fast this dashboard will blind-sign, defense-in-depth on top of the auth
// gate and per-invite consumption (finding #14): a hard ceiling so a foothold with the operator
// token still can't drive the key at machine speed.
var signLimiter = &rateLimiter{max: 60, window: time.Minute}

// requestHash is the sha256 hex of the blinded credential-request bytes (the idempotency key).
func requestHash(blinded []byte) string {
	sum := sha256.Sum256(blinded)
	return hex.EncodeToString(sum[:])
}

func handleSign(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		jsonErr(w, http.StatusMethodNotAllowed, "POST only")
		return
	}
	if !signLimiter.allow() {
		jsonErr(w, http.StatusTooManyRequests, "signing rate limit reached, slow down")
		return
	}
	var body struct {
		RequestCode string `json:"request_code"`
		InviteCode  string `json:"invite_code"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		jsonErr(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	req := body.RequestCode
	if len(req) < len(reqPrefix) || req[:len(reqPrefix)] != reqPrefix {
		jsonErr(w, http.StatusBadRequest, "not a stiq request code (must start with stiq:cred-req:1;)")
		return
	}
	blindedB64 := req[len(reqPrefix):]
	blinded, err := base64.StdEncoding.DecodeString(blindedB64)
	if err != nil {
		jsonErr(w, http.StatusBadRequest, "request code: invalid base64")
		return
	}
	// Bind every signature to consuming exactly one invite (finding #14): without this, /api/sign was
	// an unlimited blind-signing oracle that minted membership credentials / posting tokens without
	// ever spending an invite, so "one invite per member" was never enforced. This mirrors the Node
	// dashboard's issueInviteCredential path.
	inviteCode := strings.TrimSpace(body.InviteCode)
	if inviteCode == "" {
		jsonErr(w, http.StatusBadRequest, "invite code required: each signature must consume one invite")
		return
	}
	hash := requestHash(blinded)

	mu.Lock()
	idx := -1
	for i := range invites {
		if invites[i].Code == inviteCode {
			idx = i
			break
		}
	}
	if idx < 0 {
		mu.Unlock()
		jsonErr(w, http.StatusNotFound, "invite code not found")
		return
	}
	reservedNow := false
	if invites[idx].Used {
		// A used invite may only be re-signed for the SAME blinded request (a lost-response retry);
		// a different request is an attempt to mint a second credential from one invite.
		if invites[idx].RequestHash != hash {
			mu.Unlock()
			jsonErr(w, http.StatusConflict, "invite code already used")
			return
		}
		// Same request → deterministically re-sign below (BlindSign is a raw RSA op), no double spend.
	} else {
		// Reserve synchronously so two different requests can't both observe an unused invite.
		invites[idx].Used = true
		invites[idx].RequestHash = hash
		saveState()
		reservedNow = true
	}
	mu.Unlock()

	sig, err := issuer.BlindSign(blinded)
	if err != nil {
		// A signer failure must not brick a previously-unused invite: roll back only our own
		// reservation from this call.
		if reservedNow {
			mu.Lock()
			if idx < len(invites) && invites[idx].Code == inviteCode && invites[idx].RequestHash == hash {
				invites[idx].Used = false
				invites[idx].RequestHash = ""
				saveState()
			}
			mu.Unlock()
		}
		jsonErr(w, http.StatusInternalServerError, "signing failed: "+err.Error())
		return
	}

	respCode := respPrefix + base64.StdEncoding.EncodeToString(sig)

	snip := func(s string, n int) string {
		if len(s) > n {
			return s[:n] + "…"
		}
		return s
	}

	mu.Lock()
	siglog = append([]SignEntry{{
		At:       time.Now().Format("2006-01-02 15:04:05"),
		ReqSnip:  snip(req, 28),
		RespSnip: snip(respCode, 28),
	}}, siglog...)
	saveState()
	mu.Unlock()

	jsonOK(w, map[string]string{"response_code": respCode})
}

// rateLimiter is a tiny global sliding-window limiter (window/max) for the signing endpoint.
type rateLimiter struct {
	mu     sync.Mutex
	hits   []time.Time
	max    int
	window time.Duration
}

func (rl *rateLimiter) allow() bool {
	rl.mu.Lock()
	defer rl.mu.Unlock()
	now := time.Now()
	cutoff := now.Add(-rl.window)
	kept := rl.hits[:0]
	for _, t := range rl.hits {
		if t.After(cutoff) {
			kept = append(kept, t)
		}
	}
	rl.hits = kept
	if rl.max > 0 && len(rl.hits) >= rl.max {
		return false
	}
	rl.hits = append(rl.hits, now)
	return true
}

// requireOrganizerAuth wraps h with HTTP Basic Auth against token (username ignored). Constant-time
// compare so a co-located process can't recover the token by timing. Every route — including the
// dashboard HTML — is gated, so a local process without the token can't reach the signing oracle.
// (finding #14)
func requireOrganizerAuth(token string, h http.HandlerFunc) http.HandlerFunc {
	want := []byte(token)
	return func(w http.ResponseWriter, r *http.Request) {
		_, pass, ok := r.BasicAuth()
		if !ok || subtle.ConstantTimeCompare([]byte(pass), want) != 1 {
			w.Header().Set("WWW-Authenticate", `Basic realm="stiq organizer"`)
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		h(w, r)
	}
}

func handleLog(w http.ResponseWriter, r *http.Request) {
	mu.Lock()
	defer mu.Unlock()
	jsonOK(w, siglog)
}

// ── dashboard HTML ─────────────────────────────────────────────────────────
// JS uses string concatenation instead of template literals to avoid backtick
// conflicts with Go raw string literals.

const dashboardHTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>stiq organizer</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{background:#0b0b0b;color:#f2f2f2;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;min-height:100vh}
header{padding:18px 28px;border-bottom:1px solid #1a1a1a;display:flex;align-items:center;gap:14px}
header h1{font-size:17px;font-weight:700;letter-spacing:.5px;color:#e8d5b0}
header span{font-size:12px;color:#555}
main{max-width:860px;margin:0 auto;padding:28px 20px;display:grid;gap:24px}
.card{background:#111;border:1px solid #1c1c1c;border-radius:10px;padding:22px}
.card h2{font-size:13px;font-weight:600;color:#888;letter-spacing:.8px;text-transform:uppercase;margin-bottom:16px}
.row{display:flex;gap:10px;align-items:flex-start;flex-wrap:wrap}
button{background:#e8d5b0;color:#0b0b0b;border:none;border-radius:6px;padding:10px 18px;font-size:13px;font-weight:700;cursor:pointer;letter-spacing:.3px;white-space:nowrap}
button:hover{background:#d4c09a}
button.secondary{background:transparent;border:1px solid #333;color:#e8d5b0}
button.secondary:hover{border-color:#e8d5b0}
textarea{width:100%;background:#0e0e0e;border:1px solid #222;border-radius:6px;color:#f2f2f2;font-size:12px;font-family:monospace;padding:10px 12px;resize:vertical;outline:none}
textarea:focus{border-color:#444}
.code-out{background:#0e0e0e;border:1px solid #222;border-radius:6px;padding:12px;font-family:monospace;font-size:11px;color:#e8d5b0;word-break:break-all;white-space:pre-wrap;min-height:60px;cursor:pointer;user-select:all}
.pill{display:inline-block;padding:2px 9px;border-radius:20px;font-size:11px;font-weight:600}
.pill-new{background:#1d3a25;color:#4caf80}
.pill-used{background:#1e1e1e;color:#555}
table{width:100%;border-collapse:collapse;font-size:13px}
th{text-align:left;color:#555;font-size:11px;font-weight:600;letter-spacing:.6px;padding:0 0 10px;border-bottom:1px solid #1a1a1a}
td{padding:10px 0;border-bottom:1px solid #141414;color:#bbb;vertical-align:top}
td.code{color:#e8d5b0;font-family:monospace;letter-spacing:1px;font-size:13px}
.log-snip{font-family:monospace;font-size:11px;color:#555;max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.err{color:#d45;font-size:13px;margin-top:8px}
.ok{color:#4caf80;font-size:13px;margin-top:8px}
.mute{color:#555;font-size:13px;margin-top:8px}
label.lbl{font-size:10px;color:#555;letter-spacing:.8px;display:block;margin-bottom:6px;margin-top:16px}
</style>
</head>
<body>
<header>
  <div>
    <h1>stiq &mdash; organizer dashboard</h1>
    <span>All operations are local &mdash; nothing leaves this machine.</span>
  </div>
</header>
<main>

  <div class="card">
    <h2>Invite codes</h2>
    <div class="row" style="margin-bottom:16px;align-items:center">
      <button onclick="generateInvite()">+ Generate invite code</button>
      <span style="color:#555;font-size:13px">Give each code to exactly one person. They enter it in the app to start enrollment.</span>
    </div>
    <table id="inviteTable" style="display:none">
      <thead><tr><th>Code</th><th>Created</th><th>Status</th></tr></thead>
      <tbody id="inviteBody"></tbody>
    </table>
    <p id="noInvites" style="color:#555;font-size:13px">No invite codes yet.</p>
  </div>

  <div class="card">
    <h2>Sign member request</h2>
    <p style="color:#666;font-size:13px;margin-bottom:8px">
      After the member enters their invite code in the app, they get a <em>request code</em>.
      Enter the invite code you gave them and paste the request code, sign it, then send the
      response code back. Each signature consumes exactly one invite.
    </p>
    <label class="lbl">INVITE CODE YOU GAVE THIS MEMBER</label>
    <input id="inviteInput" type="text" placeholder="STIQ-XXXX-YYYY"
      style="width:100%;background:#0e0e0e;border:1px solid #222;border-radius:6px;color:#f2f2f2;font-size:13px;font-family:monospace;letter-spacing:1px;padding:10px 12px;outline:none">
    <label class="lbl">MEMBER&apos;S REQUEST CODE</label>
    <textarea id="reqInput" rows="4" placeholder="stiq:cred-req:1;..."></textarea>
    <div class="row" style="margin-top:10px;align-items:center">
      <button onclick="signRequest()">Sign &rarr;</button>
      <span id="signMsg"></span>
    </div>
    <label class="lbl">RESPONSE CODE &mdash; SEND THIS BACK TO THE MEMBER</label>
    <div class="code-out" id="respOut" onclick="copyResp()" title="Click to copy"></div>
    <p id="copyHint" style="font-size:11px;color:#555;margin-top:6px"></p>
  </div>

  <div class="card">
    <h2>Activity log</h2>
    <p style="color:#555;font-size:12px;margin-bottom:12px">Timestamps only &mdash; no identifying information is stored.</p>
    <table id="logTable" style="display:none">
      <thead><tr><th>Time</th><th>Request (snippet)</th><th>Response (snippet)</th></tr></thead>
      <tbody id="logBody"></tbody>
    </table>
    <p id="noLog" style="color:#555;font-size:13px">No signings yet.</p>
  </div>

</main>
<script>
async function api(path, method, body) {
  var r = await fetch(path, {
    method: method || 'GET',
    headers: body ? {'Content-Type':'application/json'} : {},
    body: body ? JSON.stringify(body) : undefined
  });
  return r.json();
}

async function generateInvite() {
  var data = await api('/api/invites', 'POST');
  if (data.error) { alert(data.error); return; }
  refreshInvites();
}

async function refreshInvites() {
  var list = await api('/api/invites');
  var tbody = document.getElementById('inviteBody');
  var table = document.getElementById('inviteTable');
  var none  = document.getElementById('noInvites');
  if (!list || !list.length) {
    tbody.innerHTML = '';
    table.style.display = 'none';
    none.style.display = '';
    return;
  }
  none.style.display = 'none';
  table.style.display = '';
  tbody.innerHTML = list.map(function(e) {
    var pill = e.used
      ? '<span class="pill pill-used">used</span>'
      : '<span class="pill pill-new">ready</span>';
    return '<tr><td class="code">' + e.code + '</td>' +
           '<td style="color:#555;font-size:12px">' + e.created_at + '</td>' +
           '<td>' + pill + '</td></tr>';
  }).join('');
}

async function signRequest() {
  var req    = document.getElementById('reqInput').value.trim();
  var invite = document.getElementById('inviteInput').value.trim();
  var msg    = document.getElementById('signMsg');
  var out    = document.getElementById('respOut');
  var hint   = document.getElementById('copyHint');
  out.textContent  = '';
  hint.textContent = '';
  if (!invite) { msg.innerHTML = '<span class="err">Enter the invite code first.</span>'; return; }
  if (!req) { msg.innerHTML = '<span class="err">Paste a request code first.</span>'; return; }
  msg.innerHTML = '<span style="color:#555">Signing...</span>';
  var data = await api('/api/sign', 'POST', {request_code: req, invite_code: invite});
  if (data.error) { msg.innerHTML = '<span class="err">' + data.error + '</span>'; return; }
  msg.innerHTML = '<span class="ok">Signed.</span>';
  out.textContent  = data.response_code;
  hint.textContent = 'Click the code above to copy it, then send it to the member.';
  refreshLog();
}

function copyResp() {
  var out = document.getElementById('respOut').textContent;
  if (!out) return;
  navigator.clipboard.writeText(out).then(function() {
    document.getElementById('copyHint').textContent = 'Copied to clipboard.';
  });
}

async function refreshLog() {
  var list  = await api('/api/log');
  var tbody = document.getElementById('logBody');
  var table = document.getElementById('logTable');
  var none  = document.getElementById('noLog');
  if (!list || !list.length) {
    tbody.innerHTML = '';
    table.style.display = 'none';
    none.style.display  = '';
    return;
  }
  none.style.display = 'none';
  table.style.display = '';
  tbody.innerHTML = list.map(function(e) {
    return '<tr><td style="color:#555;font-size:12px;white-space:nowrap">' + e.at + '</td>' +
           '<td class="log-snip">' + e.req_snip + '</td>' +
           '<td class="log-snip">' + e.resp_snip + '</td></tr>';
  }).join('');
}

refreshInvites();
refreshLog();
</script>
</body>
</html>`

// ── main ───────────────────────────────────────────────────────────────────

func main() {
	keyPath := flag.String("key", "issuer_private.pem", "path to issuer_private.pem")
	port := flag.Int("port", 7654, "port to listen on")
	flag.Parse()

	dataPath := os.Getenv("STIQ_ORGANIZER_DATA")
	if dataPath == "" {
		exe, err := os.Executable()
		if err != nil {
			exe = "."
		}
		dataPath = filepath.Join(filepath.Dir(exe), "organizer-data.json")
	}
	persistFile = dataPath

	sk := loadPrivateKey(*keyPath)
	issuer = membership.NewIssuer(sk)
	loadState()

	// The dashboard exposes the issuer key via /api/sign; loopback binding is NOT a trust boundary
	// against other local processes (the relay + mailbox share this host), so require an operator
	// token and fail CLOSED without one. STIQ_ORGANIZER_INSECURE=1 is an explicit opt-out for a
	// genuinely isolated offline signing box. (finding #14)
	token := os.Getenv("STIQ_ORGANIZER_TOKEN")
	insecure := os.Getenv("STIQ_ORGANIZER_INSECURE") == "1"
	if token == "" && !insecure {
		log.Fatal("refusing to start unauthenticated: set STIQ_ORGANIZER_TOKEN to a strong secret " +
			"(or STIQ_ORGANIZER_INSECURE=1 for a genuinely isolated offline box)")
	}
	guard := func(h http.HandlerFunc) http.HandlerFunc {
		if token == "" {
			return h // explicit insecure/offline mode
		}
		return requireOrganizerAuth(token, h)
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/", guard(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = fmt.Fprint(w, dashboardHTML)
	}))
	mux.HandleFunc("/api/invites", guard(handleInvites))
	mux.HandleFunc("/api/sign", guard(handleSign))
	mux.HandleFunc("/api/log", guard(handleLog))

	authNote := "token-gated"
	if token == "" {
		authNote = "UNAUTHENTICATED (STIQ_ORGANIZER_INSECURE=1)"
	}
	log.Printf("stiq organizer dashboard → http://localhost:%d (state: %s, %s)", *port, persistFile, authNote)

	addr := fmt.Sprintf("127.0.0.1:%d", *port)
	server := &http.Server{
		Addr:              addr,
		Handler:           mux,
		ReadHeaderTimeout: 5 * time.Second,
		IdleTimeout:       60 * time.Second,
	}
	if err := server.ListenAndServe(); err != nil {
		log.Fatal(err)
	}
}

func loadPrivateKey(path string) *rsa.PrivateKey {
	data, err := os.ReadFile(path)
	if err != nil {
		log.Fatalf("cannot read %s: %v", path, err)
	}
	block, _ := pem.Decode(data)
	if block == nil {
		log.Fatalf("%s: not valid PEM", path)
	}
	key, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	if err != nil {
		log.Fatalf("%s: cannot parse key: %v", path, err)
	}
	sk, ok := key.(*rsa.PrivateKey)
	if !ok {
		log.Fatalf("%s: not an RSA key", path)
	}
	return sk
}
