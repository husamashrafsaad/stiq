package policy

import (
	"context"
	"crypto/rsa"
	"encoding/base64"
	"fmt"
	"strconv"

	"github.com/nbd-wtf/go-nostr"

	"github.com/stiq/relay/internal/membership"
)

// KindMembershipBinding is the event a new member publishes once to bind their
// (on-device, organizer-unknown) npub to a blind-signed credential (PLAN.md §3.3).
// It is a regular (stored) kind — not ephemeral — so the relay returns OK:true on a
// successful bind. Clients never subscribe to it, so it does not appear in any feed.
const KindMembershipBinding = 9011

// KindGiftWrap is the NIP-17 sealed-DM envelope (PLAN.md §4.1). Its outer signer is an
// ephemeral key, so membership can't gate it; NIP-13 proof-of-work does instead.
const KindGiftWrap = 1059

// KindComment is a NIP-22 comment. Anonymous comments (PLAN.md §3.6) are signed by an
// ephemeral key (not a bound member), so they are admitted via PoW like gift wraps.
const KindComment = 1111

const (
	tagToken = "stiq_token"
	tagSig   = "stiq_sig"
	tagNonce = "nonce"
)

// Membership replaces the static allow list: a pubkey is accepted only after it binds a
// valid, unspent credential. The relay never learns which member is behind an npub.
type Membership struct {
	issuers    []*rsa.PublicKey
	store      membership.Store
	kinds      map[int]struct{}
	minPoW     int                 // NIP-13 difficulty required on gift wraps; 0 disables DMs
	organizers map[string]struct{} // privileged keys exempt from the membership gate
}

func NewMembership(issuers []*rsa.PublicKey, store membership.Store, kinds []int, minPoW int) *Membership {
	m := &Membership{
		issuers: issuers,
		store:   store,
		kinds:   make(map[int]struct{}, len(kinds)),
		minPoW:  minPoW,
	}
	for _, k := range kinds {
		m.kinds[k] = struct{}{}
	}
	return m
}

// SetOrganizers marks the given hex pubkeys as privileged: their (permitted-kind) events are
// admitted without a bound membership credential, so the organizer can publish the moderation
// config (kind 30078) without first binding a credential. See ConfigHolder.
func (m *Membership) SetOrganizers(pubkeys []string) {
	m.organizers = make(map[string]struct{}, len(pubkeys))
	for _, pk := range pubkeys {
		if pk != "" {
			m.organizers[pk] = struct{}{}
		}
	}
}

// RejectEvent admits a one-time binding event carrying a valid credential, and admits
// normal events only from already-bound npubs.
func (m *Membership) RejectEvent(ctx context.Context, event *nostr.Event) (reject bool, msg string) {
	if event.Kind == KindMembershipBinding {
		return m.handleBinding(event)
	}
	// Gift wraps are always ephemeral-signed — admit via PoW regardless of membership.
	if event.Kind == KindGiftWrap {
		return m.handlePoW(event)
	}
	// Organizer keys are privileged: admitted without a bound credential so the organizer can
	// publish moderation config. Still subject to the kind allow-list.
	if _, ok := m.organizers[event.PubKey]; ok {
		if _, ok := m.kinds[event.Kind]; !ok {
			return true, fmt.Sprintf("blocked: event kind %d not permitted", event.Kind)
		}
		return false, ""
	}
	if m.store.IsBound(event.PubKey) {
		if _, ok := m.kinds[event.Kind]; !ok {
			return true, fmt.Sprintf("blocked: event kind %d not permitted", event.Kind)
		}
		return false, ""
	}
	// Not a bound member: nothing else is admissible. Anonymous comments were removed —
	// all comments are now signed by bound members. (Gift wraps were handled above via PoW.)
	return true, "blocked: not a member (no bound credential)"
}

// handlePoW admits an ephemeral-signed event (DM gift wrap or anonymous comment) if it
// carries enough NIP-13 proof-of-work. The committed target (3rd element of the nonce tag)
// must also meet the minimum, so a sender can't get lucky with a low-effort id.
func (m *Membership) handlePoW(event *nostr.Event) (reject bool, msg string) {
	if m.minPoW <= 0 {
		return true, "blocked: proof-of-work content is disabled"
	}
	if committedDifficulty(event) < m.minPoW {
		return true, "blocked: insufficient committed proof-of-work"
	}
	if membership.LeadingZeroBits(event.ID) < m.minPoW {
		return true, "blocked: insufficient proof-of-work"
	}
	return false, ""
}

// committedDifficulty reads the target from the nonce tag: ["nonce", "<n>", "<target>"].
func committedDifficulty(event *nostr.Event) int {
	for _, tag := range event.Tags {
		if len(tag) >= 3 && tag[0] == tagNonce {
			if target, err := strconv.Atoi(tag[2]); err == nil {
				return target
			}
		}
	}
	return 0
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
