package relayapp

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/nbd-wtf/go-nostr"

	"github.com/stiq/relay/internal/config"
)

func keypair(t *testing.T) (sk, pk string) {
	t.Helper()
	sk = nostr.GeneratePrivateKey()
	pk, err := nostr.GetPublicKey(sk)
	if err != nil {
		t.Fatalf("GetPublicKey: %v", err)
	}
	return sk, pk
}

func signed(t *testing.T, sk string, kind int, content string) *nostr.Event {
	t.Helper()
	ev := &nostr.Event{Kind: kind, CreatedAt: nostr.Now(), Tags: nostr.Tags{}, Content: content}
	if err := ev.Sign(sk); err != nil {
		t.Fatalf("Sign: %v", err)
	}
	return ev
}

// newTestRelay starts the relay over a real (loopback) HTTP/WebSocket server.
func newTestRelay(t *testing.T, allowed []string) string {
	t.Helper()
	cfg := config.Config{
		Listen:         "127.0.0.1:0",
		AllowedPubkeys: allowed,
		AllowedKinds:   config.DefaultAllowedKinds,
	}
	relay, closeStore, err := New(cfg)
	if err != nil {
		t.Fatalf("build relay: %v", err)
	}
	t.Cleanup(closeStore)
	srv := httptest.NewServer(relay)
	t.Cleanup(srv.Close)
	return "ws" + strings.TrimPrefix(srv.URL, "http")
}

// publish sends one EVENT over a raw WebSocket and returns the relay's OK frame:
// ["OK", <id>, <accepted bool>, <message>].
func publish(t *testing.T, wsURL string, ev *nostr.Event) (accepted bool, msg string) {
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
	_ = c.SetWriteDeadline(time.Now().Add(5 * time.Second))
	if err := c.WriteMessage(websocket.TextMessage, payload); err != nil {
		t.Fatalf("write: %v", err)
	}

	_ = c.SetReadDeadline(time.Now().Add(5 * time.Second))
	for {
		_, data, err := c.ReadMessage()
		if err != nil {
			t.Fatalf("read: %v", err)
		}
		var frame []json.RawMessage
		if err := json.Unmarshal(data, &frame); err != nil || len(frame) < 3 {
			continue
		}
		var typ string
		_ = json.Unmarshal(frame[0], &typ)
		if typ != "OK" {
			continue // skip NOTICE / EOSE / AUTH frames
		}
		_ = json.Unmarshal(frame[2], &accepted)
		if len(frame) > 3 {
			_ = json.Unmarshal(frame[3], &msg)
		}
		return accepted, msg
	}
}

func TestRelayAcceptsWhitelistedEvent(t *testing.T) {
	skA, pkA := keypair(t)
	ws := newTestRelay(t, []string{pkA})

	accepted, msg := publish(t, ws, signed(t, skA, 1, "hello from whitelisted key"))
	if !accepted {
		t.Fatalf("expected accept over WebSocket, relay said: %q", msg)
	}
}

func TestRelayRejectsNonWhitelistedEvent(t *testing.T) {
	_, pkA := keypair(t)
	skB, _ := keypair(t) // signer NOT on the allow list
	ws := newTestRelay(t, []string{pkA})

	accepted, msg := publish(t, ws, signed(t, skB, 1, "hello from a stranger"))
	if accepted {
		t.Fatal("expected reject for non-whitelisted pubkey, relay accepted")
	}
	if !strings.Contains(msg, "allow list") {
		t.Fatalf("expected an allow-list rejection message, got %q", msg)
	}
}

func TestRelayRejectsDisallowedKind(t *testing.T) {
	skA, pkA := keypair(t)
	ws := newTestRelay(t, []string{pkA})

	// kind 1059 (NIP-17 DM) is not permitted yet (PLAN.md §4.1 / Step 16).
	accepted, _ := publish(t, ws, signed(t, skA, 1059, "dm"))
	if accepted {
		t.Fatal("expected reject for disallowed kind 1059")
	}
}
