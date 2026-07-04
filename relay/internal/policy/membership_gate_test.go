package policy

import (
	"context"
	"crypto/rsa"
	"testing"

	"github.com/nbd-wtf/go-nostr"

	"github.com/stiq/relay/internal/membership"
)

// A generous allow-list so the gate — not the kind allow-list — is what's under test.
var gateKinds = []int{0, 1, 5, 7, 42, 1018, 1068, 1111, 1222, 1244, 1311, 1984, 10000, 10003, 30023, 30078}

// boundMembership builds a Membership whose store already has one bound npub, so we can exercise
// the blindRequired gate on tokenless bound-npub events.
func boundMembership(t *testing.T, boundPubkey string) (*Membership, *rsa.PrivateKey) {
	t.Helper()
	sk := testIssuer(t)
	store := membership.NewMemStore()
	if err := store.Bind("bound-credential-id", boundPubkey); err != nil {
		t.Fatalf("bind: %v", err)
	}
	m := NewMembership([]*rsa.PublicKey{&sk.PublicKey}, store, gateKinds, 8, 0)
	return m, sk
}

func tokenless(kind int, pubkey string) *nostr.Event {
	return &nostr.Event{Kind: kind, PubKey: pubkey, Content: "hi", Tags: nostr.Tags{}}
}

// When blind is required, a bound member can no longer publish a blind-eligible content kind
// tokenless — that is exactly the bound-npub bypass (re-linkable, token-free content) we close.
func TestBlindRequiredRejectsTokenlessContentFromBoundNpub(t *testing.T) {
	m, _ := boundMembership(t, "member")
	m.SetBlindRequired(true)
	for _, kind := range []int{1, 7, 1111, 1018, 1068, 1222, 1244, 30023} {
		reject, msg := m.RejectEvent(context.Background(), tokenless(kind, "member"))
		if !reject {
			t.Errorf("kind %d from a bound npub must be rejected when blind is required", kind)
		} else if msg == "" {
			t.Errorf("kind %d: expected a rejection message", kind)
		}
	}
}

// The token path still works: a properly blind post (throwaway key + valid token) is admitted.
func TestBlindRequiredAdmitsProperBlindPost(t *testing.T) {
	m, sk := boundMembership(t, "member")
	m.SetBlindRequired(true)
	if reject, msg := m.RejectEvent(context.Background(), blindEvent(1, mintCred(t, sk))); reject {
		t.Fatalf("a proper blind post must be admitted when blind is required: %s", msg)
	}
}

// Ships dark: with the flag off (the default), the legacy bound-npub content path is unchanged.
func TestBlindRequiredShipsDark(t *testing.T) {
	m, _ := boundMembership(t, "member")
	// no SetBlindRequired — defaults false
	if reject, msg := m.RejectEvent(context.Background(), tokenless(1, "member")); reject {
		t.Fatalf("with blind not required, a bound npub's tokenless note must still be admitted: %s", msg)
	}
}

// Non-content kinds a bound npub legitimately publishes (profile, report, lists, channels, live
// chat, mod delete) stay on the bound path even when blind is required — they are NOT spam-vector
// content and, for channels/live-chat, are gated on role by GroupGuard.
func TestBlindRequiredKeepsNonContentKindsTokenless(t *testing.T) {
	m, _ := boundMembership(t, "member")
	m.SetBlindRequired(true)
	for _, kind := range []int{0, 5, 42, 1311, 1984, 10000, 10003} {
		if reject, msg := m.RejectEvent(context.Background(), tokenless(kind, "member")); reject {
			t.Errorf("kind %d must stay admissible for a bound npub even when blind is required: %s", kind, msg)
		}
	}
}

// A stranger (not bound) posting tokenless content is rejected regardless — the blind gate must not
// accidentally admit a non-member.
func TestBlindRequiredStillRejectsNonMember(t *testing.T) {
	m, _ := boundMembership(t, "member")
	m.SetBlindRequired(true)
	if reject, _ := m.RejectEvent(context.Background(), tokenless(1, "stranger")); !reject {
		t.Fatal("a non-member tokenless note must be rejected when blind is required")
	}
}

// The gate is hot-reloadable both ways.
func TestBlindRequiredToggles(t *testing.T) {
	m, _ := boundMembership(t, "member")
	m.SetBlindRequired(true)
	if reject, _ := m.RejectEvent(context.Background(), tokenless(1, "member")); !reject {
		t.Fatal("expected reject while blind required")
	}
	m.SetBlindRequired(false)
	if reject, msg := m.RejectEvent(context.Background(), tokenless(1, "member")); reject {
		t.Fatalf("expected admit after disabling blind requirement: %s", msg)
	}
}
