package policy

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"encoding/base64"
	"strconv"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/nbd-wtf/go-nostr"

	"github.com/stiq/relay/internal/membership"
)

func testIssuer(t *testing.T) *rsa.PrivateKey {
	t.Helper()
	sk, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("gen issuer key: %v", err)
	}
	return sk
}

// mintCred runs the real blind flow to produce a credential the relay will accept.
func mintCred(t *testing.T, sk *rsa.PrivateKey) membership.Credential {
	t.Helper()
	tok := make([]byte, 32)
	if _, err := rand.Read(tok); err != nil {
		t.Fatalf("rand token: %v", err)
	}
	cred, err := membership.RequestCredential(&sk.PublicKey, tok, membership.NewIssuer(sk).BlindSign)
	if err != nil {
		t.Fatalf("RequestCredential: %v", err)
	}
	return cred
}

// blindEvent builds a content event that carries a per-post token, as a client would. The
// throwaway signature is verified by a separate hook (RequireValidSignature), not the token gate
// under test, so an unsigned event with a placeholder pubkey is sufficient here.
func blindEvent(kind int, cred membership.Credential) *nostr.Event {
	event := &nostr.Event{
		Kind:    kind,
		PubKey:  "throwaway",
		Content: "hi",
		Tags: nostr.Tags{
			{"stiq_token", base64.StdEncoding.EncodeToString(cred.Token)},
			{"stiq_sig", base64.StdEncoding.EncodeToString(cred.Signature)},
		},
	}
	event.ID = event.GetID()
	return event
}

func newTokenMembership(sk *rsa.PrivateKey) *Membership {
	return NewMembership([]*rsa.PublicKey{&sk.PublicKey}, membership.NewMemStore(), []int{1, 1111}, 8, 0)
}

func TestBlindPostExactRetryAdmittedButTokenReuseRejected(t *testing.T) {
	sk := testIssuer(t)
	m := newTokenMembership(sk)
	cred := mintCred(t, sk)
	event := blindEvent(1, cred)

	if reject, msg := m.RejectEvent(context.Background(), event); reject {
		t.Fatalf("first blind post should be admitted: %s", msg)
	}
	if reject, msg := m.RejectEvent(context.Background(), event); reject {
		t.Fatalf("the exact event must be retryable after a lost OK frame: %s", msg)
	}

	different := blindEvent(1, cred)
	different.Content = "different post"
	different.ID = different.GetID()
	if reject, _ := m.RejectEvent(context.Background(), different); !reject {
		t.Fatal("the same token must not pay for a different event")
	}
}

// TestConcurrentBlindPostSpentOnce drives the full policy path under contention: N goroutines
// submit the same token concurrently through RejectEvent. Exactly one must be admitted; the rest
// must be rejected. This is the end-to-end double-spend guard — the store's compare-and-set plus
// the policy layer mapping ErrTokenSpent to a rejection must let a token through exactly once.
func TestConcurrentBlindPostSpentOnce(t *testing.T) {
	const n = 48
	sk := testIssuer(t)
	m := newTokenMembership(sk)
	cred := mintCred(t, sk)
	events := make([]*nostr.Event, n)
	for i := range events {
		events[i] = blindEvent(1, cred)
		events[i].Content = strconv.Itoa(i)
		events[i].ID = events[i].GetID()
	}

	var (
		wg       sync.WaitGroup
		start    = make(chan struct{})
		admitted atomic.Int64
	)
	for i := range events {
		wg.Add(1)
		go func(event *nostr.Event) {
			defer wg.Done()
			<-start
			if reject, _ := m.RejectEvent(context.Background(), event); !reject {
				admitted.Add(1)
			}
		}(events[i])
	}
	close(start)
	wg.Wait()

	if got := admitted.Load(); got != 1 {
		t.Fatalf("expected the token to be admitted exactly once, got %d", got)
	}
}

func TestConcurrentExactBlindPostRetriesAllAdmitted(t *testing.T) {
	const n = 48
	sk := testIssuer(t)
	m := newTokenMembership(sk)
	event := blindEvent(1, mintCred(t, sk))

	var (
		wg       sync.WaitGroup
		start    = make(chan struct{})
		admitted atomic.Int64
	)
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			if reject, _ := m.RejectEvent(context.Background(), event); !reject {
				admitted.Add(1)
			}
		}()
	}
	close(start)
	wg.Wait()

	if got := admitted.Load(); got != n {
		t.Fatalf("all exact retries should be admitted, got %d of %d", got, n)
	}
}

func TestBlindPostFromWrongIssuerRejected(t *testing.T) {
	sk := testIssuer(t)
	other := testIssuer(t)
	m := newTokenMembership(sk)
	// A credential signed by a different issuer must not verify.
	if reject, _ := m.RejectEvent(context.Background(), blindEvent(1, mintCred(t, other))); !reject {
		t.Fatal("token from the wrong issuer should be rejected")
	}
}

func TestBlindPostDisallowedKindRejected(t *testing.T) {
	sk := testIssuer(t)
	m := newTokenMembership(sk) // only kinds 1 and 1111 are allow-listed
	if reject, _ := m.RejectEvent(context.Background(), blindEvent(9999, mintCred(t, sk))); !reject {
		t.Fatal("a blind post of a non-allowed kind should be rejected")
	}
}

func TestNonMemberWithoutTokenRejected(t *testing.T) {
	sk := testIssuer(t)
	m := newTokenMembership(sk)
	ev := &nostr.Event{Kind: 1, PubKey: "stranger", Content: "spam", Tags: nostr.Tags{}}
	if reject, _ := m.RejectEvent(context.Background(), ev); !reject {
		t.Fatal("a non-member note carrying no token must be rejected")
	}
}

// A blind post never binds an npub: the store records the token spent but no membership, so the
// relay learns nothing about the author.
func TestBlindPostBindsNoNpub(t *testing.T) {
	sk := testIssuer(t)
	store := membership.NewMemStore()
	m := NewMembership([]*rsa.PublicKey{&sk.PublicKey}, store, []int{1}, 8, 0)
	ev := blindEvent(1, mintCred(t, sk))
	if reject, msg := m.RejectEvent(context.Background(), ev); reject {
		t.Fatalf("blind post should be admitted: %s", msg)
	}
	if store.IsBound(ev.PubKey) {
		t.Fatal("a blind post must not bind its throwaway pubkey")
	}
}
