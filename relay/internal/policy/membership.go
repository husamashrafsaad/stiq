package policy

import (
	"context"
	"crypto/rsa"
	"encoding/base64"
	"fmt"

	"github.com/nbd-wtf/go-nostr"

	"github.com/stiq/relay/internal/membership"
)

// KindMembershipBinding is the event a new member publishes once to bind their
// (on-device, organizer-unknown) npub to a blind-signed credential (PLAN.md §3.3).
// It is a regular (stored) kind — not ephemeral — so the relay returns OK:true on a
// successful bind. Clients never subscribe to it, so it does not appear in any feed.
const KindMembershipBinding = 9011

const (
	tagToken = "stiq_token"
	tagSig   = "stiq_sig"
)

// Membership replaces the static allow list: a pubkey is accepted only after it binds a
// valid, unspent credential. The relay never learns which member is behind an npub.
type Membership struct {
	issuers []*rsa.PublicKey
	store   membership.Store
	kinds   map[int]struct{}
}

func NewMembership(issuers []*rsa.PublicKey, store membership.Store, kinds []int) *Membership {
	m := &Membership{issuers: issuers, store: store, kinds: make(map[int]struct{}, len(kinds))}
	for _, k := range kinds {
		m.kinds[k] = struct{}{}
	}
	return m
}

// RejectEvent admits a one-time binding event carrying a valid credential, and admits
// normal events only from already-bound npubs.
func (m *Membership) RejectEvent(ctx context.Context, event *nostr.Event) (reject bool, msg string) {
	if event.Kind == KindMembershipBinding {
		return m.handleBinding(event)
	}
	if !m.store.IsBound(event.PubKey) {
		return true, "blocked: not a member (no bound credential)"
	}
	if _, ok := m.kinds[event.Kind]; !ok {
		return true, fmt.Sprintf("blocked: event kind %d not permitted", event.Kind)
	}
	return false, ""
}

func (m *Membership) handleBinding(event *nostr.Event) (reject bool, msg string) {
	cred, ok := extractCredential(event)
	if !ok {
		return true, "blocked: malformed membership binding"
	}
	if !membership.VerifyAny(m.issuers, cred) {
		return true, "blocked: invalid membership credential"
	}
	id := membership.TokenID(cred.Token)
	if m.store.IsSpent(id) {
		return true, "blocked: membership credential already used"
	}
	if err := m.store.Bind(id, event.PubKey); err != nil {
		return true, "error: could not record membership"
	}
	return false, ""
}

func extractCredential(event *nostr.Event) (membership.Credential, bool) {
	tokenB64, ok := tagValue(event, tagToken)
	if !ok {
		return membership.Credential{}, false
	}
	sigB64, ok := tagValue(event, tagSig)
	if !ok {
		return membership.Credential{}, false
	}
	token, err := base64.StdEncoding.DecodeString(tokenB64)
	if err != nil {
		return membership.Credential{}, false
	}
	sig, err := base64.StdEncoding.DecodeString(sigB64)
	if err != nil {
		return membership.Credential{}, false
	}
	return membership.Credential{Token: token, Signature: sig}, true
}

func tagValue(event *nostr.Event, name string) (string, bool) {
	for _, tag := range event.Tags {
		if len(tag) >= 2 && tag[0] == name {
			return tag[1], true
		}
	}
	return "", false
}
