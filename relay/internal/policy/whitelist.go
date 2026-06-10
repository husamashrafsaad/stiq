// Package policy implements the relay's event-admission rules.
//
// The relay is a "dumb" broker (PLAN.md §3.1): it only verifies signatures and stores
// text from pre-authorized keys. Both rules below are khatru RejectEvent hooks, applied
// BEFORE storage.
package policy

import (
	"context"
	"fmt"

	"github.com/nbd-wtf/go-nostr"
)

// Whitelist enforces the allowed_pubkeys list and the set of permitted event kinds.
type Whitelist struct {
	pubkeys map[string]struct{}
	kinds   map[int]struct{}
}

// New builds a Whitelist from hex pubkeys and permitted kinds.
func New(pubkeys []string, kinds []int) *Whitelist {
	w := &Whitelist{
		pubkeys: make(map[string]struct{}, len(pubkeys)),
		kinds:   make(map[int]struct{}, len(kinds)),
	}
	for _, pk := range pubkeys {
		w.pubkeys[pk] = struct{}{}
	}
	for _, k := range kinds {
		w.kinds[k] = struct{}{}
	}
	return w
}

// RejectEvent drops any event whose signer is not whitelisted, or whose kind is not
// permitted. This is what prevents spam, DDoS, and unauthorized access by anyone who
// discovers the .onion address (PLAN.md §3.1).
func (w *Whitelist) RejectEvent(ctx context.Context, event *nostr.Event) (reject bool, msg string) {
	if _, ok := w.pubkeys[event.PubKey]; !ok {
		return true, "blocked: pubkey not on allow list"
	}
	if _, ok := w.kinds[event.Kind]; !ok {
		return true, fmt.Sprintf("blocked: event kind %d not permitted", event.Kind)
	}
	return false, ""
}

// RequireValidSignature rejects events with a missing or forged signature. Defense in
// depth: the relay must never store an event it cannot cryptographically attribute to
// the claimed pubkey. Apply this BEFORE the whitelist so a forged event cannot
// impersonate an allowed key.
func RequireValidSignature(ctx context.Context, event *nostr.Event) (reject bool, msg string) {
	ok, err := event.CheckSignature()
	if err != nil || !ok {
		return true, "invalid: signature verification failed"
	}
	return false, ""
}
