package policy

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"sync"

	"github.com/nbd-wtf/go-nostr"
)

// KindAppData is the NIP-78 application-specific data event (addressable/replaceable by `d`
// tag). The organizer publishes the moderation root of trust here, signed by the organizer
// key (PLAN.md §3.4):
//
//	d="stiq:moderators"  → current moderator roster (`p` tags)
//	d="stiq:limits"      → rate-limit policy (JSON content), enforced by ratelimit.
//	d="stiq:tag-policy"  → community tag policy (JSON content); when it disallows member tags,
//	                       the relay rejects posts carrying `t` tags outside the community set.
const KindAppData = 30078

const (
	dModerators = "stiq:moderators"
	dLimits     = "stiq:limits"
	dTagPolicy  = "stiq:tag-policy"
	// stiqConfigPrefix scopes the organizer-only `d` tags. Any kind-30078 event whose `d`
	// starts with this is reserved to the organizer key; bound members may still publish
	// their own app data under other `d` tags.
	stiqConfigPrefix = "stiq:"
)

// Post kinds whose `t` (flair) tags are subject to the organizer's tag policy: kind-1 notes
// and kind-30023 long-form articles (both created from the composer).
const (
	kindNote     = 1
	kindLongform = 30023
)

// Voice-message kinds (NIP-A0). Off by default; admitted only when the organizer's limits
// policy sets allow_voice=true. The organizer controls whether the community has voice at all.
const (
	kindVoiceMessage = 1222
	kindVoiceComment = 1244
)

// Window is a per-window cap. 0 = unlimited.
type Window struct {
	Daily   int
	Weekly  int
	Monthly int
}

// Limits is the rate-limit policy, mirrored from the organizer's stiq:limits event.
type Limits struct {
	Posts            Window
	Comments         Window
	Channel          Window
	DMGlobalPerMin   int
	ExemptModerators bool
	// AllowVoice gates NIP-A0 voice messages community-wide. Default false — voice is off until
	// the organizer enables it.
	AllowVoice bool
}

// ConfigHolder holds the organizer-published moderation config (roster + limits). It is the
// relay's trust root: kind-30078 events with a `stiq:` `d` tag are accepted only from the
// configured organizer key(s), and applied here so the rate limiter can read the latest
// policy. Safe for concurrent use.
type ConfigHolder struct {
	mu         sync.RWMutex
	organizers map[string]struct{}
	moderators map[string]struct{}
	limits     Limits
	// Tag policy (from the organizer's stiq:tag-policy event). tagAllowMember defaults to true
	// (permissive) until an organizer event sets it false, so posts are never blocked by an
	// unconfigured relay.
	tagCommunity   map[string]struct{}
	tagAllowMember bool
	// tagMax caps the number of `t` tags on a post. 0 = unlimited.
	tagMax int
}

// NewConfigHolder builds a holder trusting the given organizer hex pubkeys.
func NewConfigHolder(organizerPubkeys []string) *ConfigHolder {
	h := &ConfigHolder{
		organizers:     make(map[string]struct{}, len(organizerPubkeys)),
		moderators:     make(map[string]struct{}),
		tagCommunity:   make(map[string]struct{}),
		tagAllowMember: true,
	}
	for _, pk := range organizerPubkeys {
		if pk != "" {
			h.organizers[pk] = struct{}{}
		}
	}
	return h
}

// Organizers returns the configured organizer hex pubkeys (for membership exemption).
func (h *ConfigHolder) Organizers() []string {
	h.mu.RLock()
	defer h.mu.RUnlock()
	out := make([]string, 0, len(h.organizers))
	for pk := range h.organizers {
		out = append(out, pk)
	}
	return out
}

// IsOrganizer reports whether pubkey is a configured organizer.
func (h *ConfigHolder) IsOrganizer(pubkey string) bool {
	h.mu.RLock()
	defer h.mu.RUnlock()
	_, ok := h.organizers[pubkey]
	return ok
}

// UpdateOrganizers atomically replaces the set of trusted organizer pubkeys.
// Called on SIGHUP to apply a hot-reloaded config without restarting the relay.
func (h *ConfigHolder) UpdateOrganizers(pubkeys []string) {
	next := make(map[string]struct{}, len(pubkeys))
	for _, pk := range pubkeys {
		if pk != "" {
			next[pk] = struct{}{}
		}
	}
	h.mu.Lock()
	h.organizers = next
	h.mu.Unlock()
}

// IsModerator reports whether pubkey is in the current organizer-published roster.
func (h *ConfigHolder) IsModerator(pubkey string) bool {
	h.mu.RLock()
	defer h.mu.RUnlock()
	_, ok := h.moderators[pubkey]
	return ok
}

// Limits returns a copy of the current rate-limit policy.
func (h *ConfigHolder) Limits() Limits {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return h.limits
}

// RejectEvent is a khatru RejectEvent hook. It (1) reserves `stiq:`-prefixed kind-30078 `d`
// tags to the organizer key (rejecting impostors) and applies accepted organizer config so the
// rate limiter sees the latest roster + limits, and (2) enforces the organizer's tag policy on
// posts when member-authored tags are disallowed.
func (h *ConfigHolder) RejectEvent(_ context.Context, event *nostr.Event) (reject bool, msg string) {
	if event.Kind == KindAppData {
		d := dTag(event)
		if !strings.HasPrefix(d, stiqConfigPrefix) {
			return false, "" // some other app's data under a non-reserved d tag
		}
		if !h.IsOrganizer(event.PubKey) {
			return true, "blocked: stiq config is reserved to the organizer key"
		}
		h.apply(event, d)
		return false, ""
	}
	if event.Kind == kindNote || event.Kind == kindLongform {
		return h.checkTags(event)
	}
	if event.Kind == kindVoiceMessage || event.Kind == kindVoiceComment {
		if h.IsOrganizer(event.PubKey) {
			return false, ""
		}
		h.mu.RLock()
		allow := h.limits.AllowVoice
		h.mu.RUnlock()
		if !allow {
			return true, "blocked: voice messages are disabled in this community"
		}
	}
	return false, ""
}

// checkTags enforces the organizer's tag policy: when member tags are disallowed, a post may
// carry only `t` (flair) tags drawn from the community tag set. Organizers themselves are
// exempt (they curate the set). No-op while member tags are allowed (the default).
func (h *ConfigHolder) checkTags(event *nostr.Event) (reject bool, msg string) {
	h.mu.RLock()
	allowMember := h.tagAllowMember
	community := h.tagCommunity
	maxTags := h.tagMax
	h.mu.RUnlock()
	// Organizers curate the policy and are exempt from it.
	if h.IsOrganizer(event.PubKey) {
		return false, ""
	}
	// Cap the number of `t` (flair) tags, regardless of whether member tags are allowed.
	if maxTags > 0 {
		count := 0
		for _, tag := range event.Tags {
			if len(tag) >= 2 && tag[0] == "t" {
				count++
			}
		}
		if count > maxTags {
			return true, fmt.Sprintf("blocked: too many tags (%d); this community allows at most %d", count, maxTags)
		}
	}
	if allowMember {
		return false, ""
	}
	for _, tag := range event.Tags {
		if len(tag) >= 2 && tag[0] == "t" {
			if _, ok := community[tag[1]]; !ok {
				return true, fmt.Sprintf("blocked: tag %q is not permitted in this community", tag[1])
			}
		}
	}
	return false, ""
}

// LoadFrom replays the latest organizer config already in storage at startup, so a restarted
// relay enforces the current policy without waiting for a republish.
func (h *ConfigHolder) LoadFrom(ctx context.Context, query func(context.Context, nostr.Filter) (chan *nostr.Event, error)) {
	if len(h.organizers) == 0 {
		return
	}
	authors := h.Organizers()
	for _, d := range []string{dModerators, dLimits, dTagPolicy} {
		ch, err := query(ctx, nostr.Filter{
			Kinds:   []int{KindAppData},
			Authors: authors,
			Tags:    nostr.TagMap{"d": []string{d}},
		})
		if err != nil {
			continue
		}
		var latest *nostr.Event
		for ev := range ch {
			if latest == nil || ev.CreatedAt > latest.CreatedAt {
				latest = ev
			}
		}
		if latest != nil {
			h.apply(latest, d)
		}
	}
}

func (h *ConfigHolder) apply(event *nostr.Event, d string) {
	switch d {
	case dModerators:
		mods := make(map[string]struct{})
		for _, tag := range event.Tags {
			if len(tag) >= 2 && tag[0] == "p" && tag[1] != "" {
				mods[tag[1]] = struct{}{}
			}
		}
		h.mu.Lock()
		h.moderators = mods
		h.mu.Unlock()
	case dLimits:
		var raw limitsJSON
		if err := json.Unmarshal([]byte(event.Content), &raw); err != nil {
			return
		}
		h.mu.Lock()
		h.limits = raw.toLimits()
		h.mu.Unlock()
	case dTagPolicy:
		var raw tagPolicyJSON
		if err := json.Unmarshal([]byte(event.Content), &raw); err != nil {
			return
		}
		community := make(map[string]struct{}, len(raw.CT))
		for _, t := range raw.CT {
			if t != "" {
				community[t] = struct{}{}
			}
		}
		maxTags := 0
		if raw.Max != nil && *raw.Max > 0 {
			maxTags = *raw.Max
		}
		h.mu.Lock()
		h.tagCommunity = community
		h.tagAllowMember = raw.Mem == nil || *raw.Mem // absent ⇒ permissive
		h.tagMax = maxTags
		h.mu.Unlock()
	}
}

// tagPolicyJSON is the compact wire form of the organizer's tag policy (shared with the client
// and join code): ct = community tags, pin = pin-first (UX only, relay ignores), mem = whether
// members may author their own tags.
type tagPolicyJSON struct {
	CT  []string `json:"ct"`
	Pin *bool    `json:"pin"`
	Mem *bool    `json:"mem"`
	Max *int     `json:"max"`
}

func dTag(event *nostr.Event) string {
	for _, tag := range event.Tags {
		if len(tag) >= 2 && tag[0] == "d" {
			return tag[1]
		}
	}
	return ""
}

type windowJSON struct {
	Daily   int `json:"daily"`
	Weekly  int `json:"weekly"`
	Monthly int `json:"monthly"`
}

func (w windowJSON) toWindow() Window { return Window{Daily: w.Daily, Weekly: w.Weekly, Monthly: w.Monthly} }

type limitsJSON struct {
	Posts            windowJSON `json:"posts"`
	Comments         windowJSON `json:"comments"`
	Channel          windowJSON `json:"channel"`
	DMGlobalPerMin   int        `json:"dm_global_per_min"`
	ExemptModerators bool       `json:"exempt_moderators"`
	AllowVoice       bool       `json:"allow_voice"`
}

func (l limitsJSON) toLimits() Limits {
	return Limits{
		Posts:            l.Posts.toWindow(),
		Comments:         l.Comments.toWindow(),
		Channel:          l.Channel.toWindow(),
		DMGlobalPerMin:   l.DMGlobalPerMin,
		ExemptModerators: l.ExemptModerators,
		AllowVoice:       l.AllowVoice,
	}
}
