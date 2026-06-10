package policy

import (
	"context"
	"testing"

	"github.com/nbd-wtf/go-nostr"
)

func mustKeypair(t *testing.T) (sk, pk string) {
	t.Helper()
	sk = nostr.GeneratePrivateKey()
	pk, err := nostr.GetPublicKey(sk)
	if err != nil {
		t.Fatalf("GetPublicKey: %v", err)
	}
	return sk, pk
}

func signedEvent(t *testing.T, sk string, kind int) *nostr.Event {
	t.Helper()
	ev := &nostr.Event{
		Kind:      kind,
		CreatedAt: nostr.Now(),
		Tags:      nostr.Tags{},
		Content:   "hello",
	}
	if err := ev.Sign(sk); err != nil {
		t.Fatalf("Sign: %v", err)
	}
	return ev
}

func TestWhitelistAcceptsAuthorizedPubkey(t *testing.T) {
	sk, pk := mustKeypair(t)
	w := New([]string{pk}, []int{1, 7, 1111, 1984})
	reject, msg := w.RejectEvent(context.Background(), signedEvent(t, sk, 1))
	if reject {
		t.Fatalf("expected accept, got reject: %s", msg)
	}
}

func TestWhitelistRejectsUnauthorizedPubkey(t *testing.T) {
	_, pkAllowed := mustKeypair(t)
	skOther, _ := mustKeypair(t)
	w := New([]string{pkAllowed}, []int{1})
	reject, msg := w.RejectEvent(context.Background(), signedEvent(t, skOther, 1))
	if !reject {
		t.Fatal("expected reject for non-whitelisted pubkey")
	}
	if msg == "" {
		t.Fatal("expected a rejection message")
	}
}

func TestWhitelistRejectsDisallowedKind(t *testing.T) {
	sk, pk := mustKeypair(t)
	// kind 1059 (NIP-17 DM gift wrap) is intentionally NOT permitted yet
	// (PLAN.md §4.1 / Step 16).
	w := New([]string{pk}, []int{1, 7, 1111, 1984})
	reject, _ := w.RejectEvent(context.Background(), signedEvent(t, sk, 1059))
	if !reject {
		t.Fatal("expected reject for disallowed kind 1059")
	}
}

func TestRequireValidSignatureAcceptsGenuine(t *testing.T) {
	sk, _ := mustKeypair(t)
	reject, msg := RequireValidSignature(context.Background(), signedEvent(t, sk, 1))
	if reject {
		t.Fatalf("expected accept, got reject: %s", msg)
	}
}

func TestRequireValidSignatureRejectsForgery(t *testing.T) {
	sk, _ := mustKeypair(t)
	ev := signedEvent(t, sk, 1)
	ev.Content = "tampered after signing" // signature no longer matches
	reject, _ := RequireValidSignature(context.Background(), ev)
	if !reject {
		t.Fatal("expected reject for tampered event")
	}
}
