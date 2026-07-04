package relayapp

import (
	"crypto/rsa"
	"encoding/base64"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/nbd-wtf/go-nostr"

	"github.com/stiq/relay/internal/config"
	"github.com/stiq/relay/internal/membership"
)

// publishOutcome is like publish() but never Fatals: it distinguishes the three outcomes a media
// post can hit — "ok-true", "ok-false" (with a reason), and "dropped-no-ok" (the WS
// SetReadLimit(512000) close, which sends NO OK frame and is logged nowhere). This is the exact
// distinction the inline-media-post investigation needed: a policy rejection returns an OK frame,
// but an over-frame-limit event is silently dropped and the client only ever sees a publish timeout.
func publishOutcome(t *testing.T, wsURL string, ev *nostr.Event) (outcome string) {
	t.Helper()
	c, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer c.Close()

	payload, err := json.Marshal([]any{"EVENT", ev})
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	_ = c.SetWriteDeadline(time.Now().Add(10 * time.Second))
	if err := c.WriteMessage(websocket.TextMessage, payload); err != nil {
		return "dropped-no-ok"
	}
	_ = c.SetReadDeadline(time.Now().Add(10 * time.Second))
	for {
		_, data, err := c.ReadMessage()
		if err != nil {
			return "dropped-no-ok" // relay closed/reset the socket → client sees only a timeout
		}
		var frame []json.RawMessage
		if err := json.Unmarshal(data, &frame); err != nil || len(frame) < 3 {
			continue
		}
		var typ string
		_ = json.Unmarshal(frame[0], &typ)
		if typ != "OK" {
			continue
		}
		var accepted bool
		_ = json.Unmarshal(frame[2], &accepted)
		if accepted {
			return "ok-true"
		}
		return "ok-false"
	}
}

// blindNoteOfSize builds a kind-1 blind note whose content is `size` bytes — mirroring the client's
// inline-media path (base64 media rides inside event.content, plus the stiq_token/sig/attr tags).
func blindNoteOfSize(t *testing.T, throwawaySK string, cred membership.Credential, size int) *nostr.Event {
	t.Helper()
	ev := &nostr.Event{
		Kind:      1,
		CreatedAt: nostr.Now(),
		Tags: nostr.Tags{
			{"stiq_token", base64.StdEncoding.EncodeToString(cred.Token)},
			{"stiq_sig", base64.StdEncoding.EncodeToString(cred.Signature)},
			{"stiq_attr", strings.Repeat("a", 220)}, // ~ a real NIP-44 attestation ciphertext
		},
		Content: strings.Repeat("x", size),
	}
	if err := ev.Sign(throwawaySK); err != nil {
		t.Fatalf("Sign blind note: %v", err)
	}
	return ev
}

// mediaRelay reproduces the DEPLOYED relay config (max_event_bytes = 524288, pushed 2026-07-05)
// with khatru's WS MaxMessageSize left at its 512000 default (the STIQ relay never overrides it).
func mediaRelay(t *testing.T) (ws string, issuerSK *rsa.PrivateKey) {
	t.Helper()
	sk, issuerPEM := issuerKeyPEM(t)
	cfg := config.Config{
		Listen:           "127.0.0.1:0",
		IssuerPublicKeys: []string{issuerPEM},
		AllowedKinds:     config.DefaultAllowedKinds,
		MaxEventBytes:    524288, // the 2026-07-05 change
	}
	relay, closeStore, _, err := New(cfg)
	if err != nil {
		t.Fatalf("build relay: %v", err)
	}
	t.Cleanup(closeStore)
	srv := httptest.NewServer(relay)
	t.Cleanup(srv.Close)
	return "ws" + strings.TrimPrefix(srv.URL, "http"), sk
}

// TestDeployedRelayAcceptsRealisticMediaNotes proves the relay is NOT the cause of the inline-media
// post failure: with the deployed config it ACCEPTS blind notes carrying a max picture (~64KB), a
// ~30s audio clip (~180KB) and a max voice payload (~267KB base64). Realistic media rides through.
func TestDeployedRelayAcceptsRealisticMediaNotes(t *testing.T) {
	ws, sk := mediaRelay(t)

	for _, tc := range []struct {
		name  string
		bytes int
	}{
		{"max picture base64 (~64KB)", 64 * 1024},
		{"~30s audio base64 (~180KB)", 180 * 1024},
		{"max voice base64 (~267KB)", 273068},
		{"generous headroom (~400KB)", 400 * 1024},
	} {
		tw, _ := keypair(t)
		got := publishOutcome(t, ws, blindNoteOfSize(t, tw, makeCredential(t, sk), tc.bytes))
		if got != "ok-true" {
			t.Fatalf("%s: realistic media note should be accepted, got %q", tc.name, got)
		}
	}
}

// TestRelayWSFrameLimitIsFarAboveMedia documents the ONLY size ceiling that actually bites: khatru's
// WS MaxMessageSize (512000). An event whose on-wire frame exceeds it is dropped with a close 1009 and
// NO OK frame — the "silent, unlogged" failure the investigation chased. Crucially that wall sits at
// ~510KB of content, far above any single inline-media note the client can build (picture cap 64KB,
// voice cap 200KB decoded ≈ 267KB base64) — so it cannot explain the reported failure.
func TestRelayWSFrameLimitIsFarAboveMedia(t *testing.T) {
	ws, sk := mediaRelay(t)

	// Content ~500KB → wire frame ~501KB (< 512000): still accepted.
	tw1, _ := keypair(t)
	if got := publishOutcome(t, ws, blindNoteOfSize(t, tw1, makeCredential(t, sk), 500000)); got != "ok-true" {
		t.Fatalf("a ~500KB note is under the WS limit and should be accepted, got %q", got)
	}
	// Content ~515KB → wire frame > 512000: dropped with no OK (close 1009).
	tw2, _ := keypair(t)
	if got := publishOutcome(t, ws, blindNoteOfSize(t, tw2, makeCredential(t, sk), 515000)); got != "dropped-no-ok" {
		t.Fatalf("a note whose frame exceeds 512000 must be dropped with no OK, got %q", got)
	}
}
