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

// KindEnrollRequest / KindEnrollResponse are the credential-exchange mailbox events
// (PLAN.md §3.3, smoother-onboarding). A *not-yet-bound* member drops a blinded-token
// request addressed to the organizer; the organizer drops a blind-signature response
// addressed to the member's ephemeral reply key. Both are signed by ephemeral keys (the
// member is unbound by definition during enrollment, and the organizer uses a dedicated
// mailbox key), so — exactly like gift wraps — membership can't gate them and NIP-13
// proof-of-work does instead. They are store-and-forward (the relay holds them until the
// other side picks them up) and carry a NIP-40 expiration so the mailbox self-purges.
const (
	KindEnrollRequest  = 9020
	KindEnrollResponse = 9021
)

const (
	tagToken = "stiq_token"
	tagSig   = "stiq_sig"
	tagNonce = "nonce"
)

// Membership replaces the static allow list: a pubkey is accepted only after it binds a
// valid, unspent credential. The relay never learns which member is behind an npub.
type Membership struct {
	issuers          []*rsa.PublicKey
	store            membership.Store
	kinds            map[int]struct{}
	minPoW           int // NIP-13 difficulty required on gift wraps; 0 disables DMs
	enrollPoW        int // NIP-13 difficulty for enroll-mailbox kinds; 0 falls back to minPoW
	organizerPubkeys map[string]struct{} // bypass membership check (kind-30078 tag policy)
	allowedTags      map[string]struct{} // nil = no restriction
	allowMemberTags  bool                // whether members may use tags not in allowedTags
}

func NewMembership(issuers []*rsa.PublicKey, store membership.Store, kinds []int, minPoW, enrollPoW int) *Membership {
	m := &Membership{
		issuers:         issuers,
		store:           store,
		kinds:           make(map[int]struct{}, len(kinds)),
		minPoW:          minPoW,
		enrollPoW:       enrollPoW,
		allowMemberTags: true,
	}
	for _, k := range kinds {
		m.kinds[k] = struct{}{}
	}
	return m
}

// WithOrganizerPubkeys sets the hex pubkeys whose events bypass the membership check.
func (m *Membership) WithOrganizerPubkeys(pubkeys []string) *Membership {
	m.organizerPubkeys = make(map[string]struct{}, len(pubkeys))
	for _, pk := range pubkeys {
		m.organizerPubkeys[pk] = struct{}{}
	}
	return m
}

// WithTagPolicy configures the relay-side tag enforcement. allowedTags = nil means no
// restriction; non-nil means the listed tags are the allowed set. allowMemberTags controls
// whether members may use tags outside that set.
func (m *Membership) WithTagPolicy(allowedTags []string, allowMemberTags bool) *Membership {
	if len(allowedTags) > 0 {
		m.allowedTags = make(map[string]struct{}, len(allowedTags))
		for _, t := range allowedTags {
			m.allowedTags[t] = struct{}{}
		}
	}
	m.allowMemberTags = allowMemberTags
	return m
}

// enrollDifficulty is the PoW required on the credential-exchange mailbox kinds. A typically
// lower bar than DMs so a phone can mine an enrollment request in pure JS; falls back to the
// gift-wrap difficulty when unset.
func (m *Membership) enrollDifficulty() int {
	if m.enrollPoW > 0 {
		return m.enrollPoW
	}
	return m.minPoW
}

// KindTagPolicy is the NIP-78 kind for organizer tag policy events.
const KindTagPolicy = 30078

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
	// Organizer pubkeys bypass membership so they can publish kind-30078 tag policy events.
	if len(m.organizerPubkeys) > 0 {
		if _, isOrganizer := m.organizerPubkeys[event.PubKey]; isOrganizer {
			if _, ok := m.kinds[event.Kind]; !ok {
				return true, fmt.Sprintf("blocked: event kind %d not permitted", event.Kind)
			}
			return false, ""
		}
	}
	if m.store.IsBound(event.PubKey) {
		if _, ok := m.kinds[event.Kind]; !ok {
			return true, fmt.Sprintf("blocked: event kind %d not permitted", event.Kind)
		}
		// Enforce tag policy: check `t` tags on kind-1 posts.
		if event.Kind == 1 && m.allowedTags != nil && !m.allowMemberTags {
			for _, tag := range event.Tags {
				if len(tag) >= 2 && tag[0] == "t" {
					if _, allowed := m.allowedTags[tag[1]]; !allowed {
						return true, fmt.Sprintf("blocked: tag %q is not permitted in this community", tag[1])
					}
				}
			}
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
