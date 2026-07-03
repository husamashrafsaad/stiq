package policy

import (
	"context"
	"crypto/rsa"
	"encoding/base64"
	"errors"
	"fmt"
	"strconv"
	"sync"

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

// KindEnrollRequest / KindEnrollResponse are the credential-exchange mailbox events
// (PLAN.md §3.3, smoother-onboarding). A *not-yet-bound* member drops a blinded-token
// request addressed to the organizer; the organizer drops a blind-signature response
// addressed to the member's ephemeral reply key. Both are signed by ephemeral keys (the
// member is unbound by definition during enrollment, and the organizer uses a dedicated
// mailbox key), so — exactly like gift wraps — membership can't gate them and NIP-13
// proof-of-work does instead. They are store-and-forward (the relay holds them until the
// other side picks them up) and carry a NIP-40 expiration so the mailbox self-purges.
//
// NOTE: the response is 9023 (not 9022/9021) to avoid colliding with NIP-29's group
// join/leave-request kinds (9021/9022), which the group guard handles.
const (
	KindEnrollRequest  = 9020
	KindEnrollResponse = 9023
)

// KindDrawRequest / KindDrawResponse are the epoch-token-draw mailbox events (PLAN.md §3.6). A
// member drops a draw request carrying their (blind, unlinkable) membership credential plus a
// batch of blinded tokens, addressed to the organizer; the organizer drops the blind signatures
// addressed to the member's ephemeral reply key. Both are ephemeral-signed and store-and-forward,
// so — exactly like the enrollment mailbox — membership can't gate them and NIP-13 proof-of-work
// does instead. The credential itself (not the relay) authenticates the draw at the organizer.
const (
	KindDrawRequest  = 9024
	KindDrawResponse = 9025
)

const (
	tagToken = "stiq_token"
	tagSig   = "stiq_sig"
	tagNonce = "nonce"
)

// Membership replaces the static allow list: a pubkey is accepted only after it binds a
// valid, unspent credential. The relay never learns which member is behind an npub.
type Membership struct {
	issuers   []*rsa.PublicKey
	store     membership.Store
	kinds     map[int]struct{}
	minPoW    int // NIP-13 difficulty required on gift wraps; 0 disables DMs
	enrollPoW int // NIP-13 difficulty for enroll-mailbox kinds; 0 falls back to minPoW

	mu         sync.RWMutex
	organizers map[string]struct{} // privileged keys exempt from the membership gate; guarded by mu
}

func NewMembership(issuers []*rsa.PublicKey, store membership.Store, kinds []int, minPoW, enrollPoW int) *Membership {
	m := &Membership{
		issuers:   issuers,
		store:     store,
		kinds:     make(map[int]struct{}, len(kinds)),
		minPoW:    minPoW,
		enrollPoW: enrollPoW,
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
	next := make(map[string]struct{}, len(pubkeys))
	for _, pk := range pubkeys {
		if pk != "" {
			next[pk] = struct{}{}
		}
	}
	m.mu.Lock()
	m.organizers = next
	m.mu.Unlock()
}

// UpdateOrganizers is an alias for SetOrganizers used on SIGHUP hot-reload.
func (m *Membership) UpdateOrganizers(pubkeys []string) { m.SetOrganizers(pubkeys) }

// enrollDifficulty is the PoW required on the credential-exchange mailbox kinds. A typically
// lower bar than DMs so a phone can mine an enrollment request in pure JS; falls back to the
// gift-wrap difficulty when unset.
func (m *Membership) enrollDifficulty() int {
	if m.enrollPoW > 0 {
		return m.enrollPoW
	}
	return m.minPoW
}

// RejectEvent admits a one-time binding event carrying a valid credential, and admits
// normal events only from already-bound npubs.
func (m *Membership) RejectEvent(ctx context.Context, event *nostr.Event) (reject bool, msg string) {
	if event.Kind == KindMembershipBinding {
		return m.handleBinding(event)
	}
	// Gift wraps are ephemeral-signed — admit via PoW regardless of membership.
	if event.Kind == KindGiftWrap {
		return m.handlePoW(event, m.minPoW)
	}
	// Credential-exchange mailbox events are likewise ephemeral-signed (the sender is unbound
	// during enrollment), admitted via a typically-lower enroll PoW.
	if event.Kind == KindEnrollRequest || event.Kind == KindEnrollResponse {
		return m.handlePoW(event, m.enrollDifficulty())
	}
	// Epoch-token-draw mailbox: same PoW-gated store-and-forward as enrollment.
	if event.Kind == KindDrawRequest || event.Kind == KindDrawResponse {
		return m.handlePoW(event, m.enrollDifficulty())
	}
	// Blind post (PLAN.md §3.6 generalized to all content): an allow-listed content kind signed
	// by a throwaway key and carrying a per-post anti-spam token. Admit iff the token verifies
	// and is unspent, then spend it. The relay never learns the author (that rides encrypted in
	// the stiq_attr tag, which the relay ignores). This is the primary posting path; the
	// organizer + bound-npub paths below remain for organizer config and migration.
	if hasToken(event) {
		return m.handleBlindPost(event)
	}
	// Organizer keys are privileged: admitted without a bound credential so the organizer can
	// publish moderation config (roster, limits, tag policy). Still subject to the kind
	// allow-list. The ConfigHolder gate (next in the reject chain) further restricts which
	// `stiq:` config `d` tags they may write.
	m.mu.RLock()
	_, isOrg := m.organizers[event.PubKey]
	m.mu.RUnlock()
	if isOrg {
		if _, ok := m.kinds[event.Kind]; !ok {
			return true, fmt.Sprintf("blocked: event kind %d not permitted", event.Kind)
		}
		return false, ""
	}
	if m.store.IsBound(event.PubKey) {
		if _, ok := m.kinds[event.Kind]; !ok {
			return true, fmt.Sprintf("blocked: event kind %d not permitted", event.Kind)
		}
		// Tag policy (organizer's allow-member-tags=false) is enforced by ConfigHolder, which
		// holds the live policy from the organizer's kind-30078 event.
		return false, ""
	}
	// Not a bound member: nothing else is admissible. Anonymous comments were removed —
	// all comments are now signed by bound members. (Gift wraps were handled above via PoW.)
	return true, "blocked: not a member (no bound credential)"
}

// handlePoW admits an ephemeral-signed event (DM gift wrap or anonymous comment) if it
// carries enough NIP-13 proof-of-work. The committed target (3rd element of the nonce tag)
// must also meet the minimum, so a sender can't get lucky with a low-effort id.
func (m *Membership) handlePoW(event *nostr.Event, difficulty int) (reject bool, msg string) {
	if difficulty <= 0 {
		return true, "blocked: proof-of-work content is disabled"
	}
	if committedDifficulty(event) < difficulty {
		return true, "blocked: insufficient committed proof-of-work"
	}
	if membership.LeadingZeroBits(event.ID) < difficulty {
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

// handleBlindPost admits a per-post blind token: verify the issuer signature, ensure the token
// is unspent, then spend it. Unlike handleBinding it binds no npub — each post spends its own
// token and is signed by a throwaway key, so posting cannot be rate-limited per-identity (the
// token count is the limit) and the relay stays blind to the author.
func (m *Membership) handleBlindPost(event *nostr.Event) (reject bool, msg string) {
	if _, ok := m.kinds[event.Kind]; !ok {
		return true, fmt.Sprintf("blocked: event kind %d not permitted", event.Kind)
	}
	cred, ok := extractCredential(event)
	if !ok {
		return true, "blocked: malformed blind-post token"
	}
	if !membership.VerifyAny(m.issuers, cred) {
		return true, "blocked: invalid blind-post token"
	}
	id := membership.TokenID(cred.Token)
	if m.store.IsSpent(id) {
		return true, "blocked: token already spent"
	}
	// Spend re-checks spent-ness under its write lock and returns ErrTokenSpent if it lost the race
	// with a concurrent post spending the same token — treat that as a double-spend rejection, not
	// a server error, so the token is honored exactly once even when khatru serves both concurrently.
	if err := m.store.Spend(id); err != nil {
		if errors.Is(err, membership.ErrTokenSpent) {
			return true, "blocked: token already spent"
		}
		return true, "error: could not record token"
	}
	return false, ""
}

// hasToken reports whether the event carries a per-post anti-spam token tag. The kind-9011
// binding event also carries this tag but is handled earlier in RejectEvent, so this only ever
// classifies content events as blind posts.
func hasToken(event *nostr.Event) bool {
	_, ok := tagValue(event, tagToken)
	return ok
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
	// Bind re-checks spent-ness under its write lock and returns ErrTokenSpent if it lost the race
	// with a concurrent binding of the same credential — treat that as "already used", not a server
	// error, so one credential can never mint two accounts (the double-spend race, PLAN.md §3.3).
	if err := m.store.Bind(id, event.PubKey); err != nil {
		if errors.Is(err, membership.ErrTokenSpent) {
			return true, "blocked: membership credential already used"
		}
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
