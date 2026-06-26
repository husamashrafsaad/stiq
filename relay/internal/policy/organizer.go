package policy

import (
	"context"
	"encoding/json"
	"strings"
	"sync"

	"github.com/nbd-wtf/go-nostr"
)

// KindAppData is the NIP-78 application-specific data event (addressable/replaceable by `d`
// tag). The organizer publishes the moderation root of trust here, signed by the organizer
// key (PLAN.md §3.4):
//
//	d="stiq:moderators" → current moderator roster (`p` tags)
//	d="stiq:limits"     → rate-limit policy (JSON content), enforced by ratelimit.
const KindAppData = 30078

const (
	dModerators = "stiq:moderators"
	dLimits     = "stiq:limits"
	// stiqConfigPrefix scopes the organizer-only `d` tags. Any kind-30078 event whose `d`
	// starts with this is reserved to the organizer key; bound members may still publish
	// their own app data under other `d` tags.
	stiqConfigPrefix = "stiq:"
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
}

// NewConfigHolder builds a holder trusting the given organizer hex pubkeys.
func NewConfigHolder(organizerPubkeys []string) *ConfigHolder {
	h := &ConfigHolder{
		organizers: make(map[string]struct{}, len(organizerPubkeys)),
		moderators: make(map[string]struct{}),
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
	out := make([]string, 0, len(h.organizers))
	for pk := range h.organizers {
		out = append(out, pk)
	}
	return out
}

// IsOrganizer reports whether pubkey is a configured organizer.
func (h *ConfigHolder) IsOrganizer(pubkey string) bool {
	_, ok := h.organizers[pubkey]
	return ok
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

// RejectEvent is a khatru RejectEvent hook. It reserves `stiq:`-prefixed kind-30078 `d` tags
// to the organizer key (rejecting impostors), and applies accepted organizer config so the
// rate limiter sees the latest roster + limits.
func (h *ConfigHolder) RejectEvent(_ context.Context, event *nostr.Event) (reject bool, msg string) {
	if event.Kind != KindAppData {
		return false, ""
	}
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

// LoadFrom replays the latest organizer config already in storage at startup, so a restarted
// relay enforces the current policy without waiting for a republish.
func (h *ConfigHolder) LoadFrom(ctx context.Context, query func(context.Context, nostr.Filter) (chan *nostr.Event, error)) {
	if len(h.organizers) == 0 {
		return
	}
	authors := h.Organizers()
	for _, d := range []string{dModerators, dLimits} {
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
	}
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
}

func (l limitsJSON) toLimits() Limits {
	return Limits{
		Posts:            l.Posts.toWindow(),
		Comments:         l.Comments.toWindow(),
		Channel:          l.Channel.toWindow(),
		DMGlobalPerMin:   l.DMGlobalPerMin,
		ExemptModerators: l.ExemptModerators,
	}
}
