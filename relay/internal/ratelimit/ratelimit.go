// Package ratelimit bounds how much each member can write so the relay can't grow without
// limit (PLAN.md §3.4, objective: prevent spam + preserve relay storage/cost).
//
// Per-user caps apply to posts / comments / channel messages — all signed by bound npubs, so
// the relay can attribute them. DMs (kind-1059 gift wraps) are ephemeral-signed to hide the
// sender, so they cannot be attributed to a user; they get a single GLOBAL per-minute cap
// instead. The caps themselves come live from the organizer's policy (policy.ConfigHolder).
package ratelimit

import (
	"context"
	"sync"
	"time"

	"github.com/nbd-wtf/go-nostr"

	"github.com/stiq/relay/internal/policy"
)

const (
	stiqCommentMarker = "stiq-comment"
	secondsPerDay     = 86400
	// retainDays bounds per-user memory: monthly windows need 30 days, keep a little slack.
	retainDays = 31
)

// Source supplies the live policy the limiter enforces.
type Source interface {
	Limits() policy.Limits
	IsModerator(pubkey string) bool
}

type category int

const (
	catNone category = iota
	catPost
	catComment
	catChannel
	catDM
)

// userCounters holds per-day event counts per category for one pubkey.
type userCounters struct {
	// days maps a day index (unix/86400) to per-category counts.
	days map[int64]*[catChannel + 1]int
}

// Limiter is a khatru RejectEvent hook enforcing the organizer's rate-limit policy.
type Limiter struct {
	src Source
	now func() time.Time

	mu    sync.Mutex
	users map[string]*userCounters
	dm    []int64 // unix-second timestamps of recent DM gift wraps (global sliding window)
}

// New builds a limiter reading its caps from src.
func New(src Source) *Limiter {
	return &Limiter{src: src, now: time.Now, users: make(map[string]*userCounters)}
}

// RejectEvent admits an event only if it stays within the configured caps. It is the last
// admission hook, so a non-reject here means the event is stored — we count it on admit.
func (l *Limiter) RejectEvent(_ context.Context, event *nostr.Event) (reject bool, msg string) {
	// Blind posts carry a per-post token and are signed by a throwaway key: the token gate
	// already bounded them, and per-pubkey counting here would be useless (a fresh key per post
	// never repeats) and a slow memory leak (one map entry per throwaway key). Skip them.
	if isBlindPost(event) {
		return false, ""
	}
	cat := categorize(event)
	if cat == catNone {
		return false, ""
	}
	limits := l.src.Limits()
	now := l.now()

	if cat == catDM {
		return l.admitDM(now, limits)
	}

	if limits.ExemptModerators && l.src.IsModerator(event.PubKey) {
		return false, ""
	}
	win := windowFor(cat, limits)
	if win == (policy.Window{}) {
		return false, "" // category unlimited
	}
	return l.admitUser(event.PubKey, cat, now, win)
}

func (l *Limiter) admitUser(pubkey string, cat category, now time.Time, win policy.Window) (bool, string) {
	today := now.Unix() / secondsPerDay
	l.mu.Lock()
	defer l.mu.Unlock()

	uc := l.users[pubkey]
	if uc == nil {
		uc = &userCounters{days: make(map[int64]*[catChannel + 1]int)}
		l.users[pubkey] = uc
	}
	uc.prune(today)

	daily, weekly, monthly := uc.sums(cat, today)
	if exceeds(win.Daily, daily) {
		return true, "blocked: daily " + name(cat) + " limit reached"
	}
	if exceeds(win.Weekly, weekly) {
		return true, "blocked: weekly " + name(cat) + " limit reached"
	}
	if exceeds(win.Monthly, monthly) {
		return true, "blocked: monthly " + name(cat) + " limit reached"
	}

	bucket := uc.days[today]
	if bucket == nil {
		bucket = &[catChannel + 1]int{}
		uc.days[today] = bucket
	}
	bucket[cat]++
	return false, ""
}

func (l *Limiter) admitDM(now time.Time, limits policy.Limits) (bool, string) {
	if limits.DMGlobalPerMin <= 0 {
		return false, "" // no global DM cap configured
	}
	cutoff := now.Add(-time.Minute).Unix()
	l.mu.Lock()
	defer l.mu.Unlock()
	// drop timestamps older than a minute
	kept := l.dm[:0]
	for _, ts := range l.dm {
		if ts >= cutoff {
			kept = append(kept, ts)
		}
	}
	l.dm = kept
	if len(l.dm) >= limits.DMGlobalPerMin {
		return true, "blocked: community DM rate limit reached, try again shortly"
	}
	l.dm = append(l.dm, now.Unix())
	return false, ""
}

// exceeds reports whether admitting one more (count+1) would break a cap. limit 0 = unlimited.
func exceeds(limit, count int) bool { return limit > 0 && count+1 > limit }

// sums returns the daily, weekly (7d), and monthly (30d) counts for a category.
func (uc *userCounters) sums(cat category, today int64) (daily, weekly, monthly int) {
	for day, bucket := range uc.days {
		age := today - day
		if age < 0 {
			continue
		}
		c := bucket[cat]
		if age == 0 {
			daily += c
		}
		if age < 7 {
			weekly += c
		}
		if age < 30 {
			monthly += c
		}
	}
	return
}

func (uc *userCounters) prune(today int64) {
	for day := range uc.days {
		if today-day >= retainDays {
			delete(uc.days, day)
		}
	}
}

func windowFor(cat category, l policy.Limits) policy.Window {
	switch cat {
	case catPost:
		return l.Posts
	case catComment:
		return l.Comments
	case catChannel:
		return l.Channel
	default:
		return policy.Window{}
	}
}

func name(cat category) string {
	switch cat {
	case catPost:
		return "post"
	case catComment:
		return "comment"
	case catChannel:
		return "channel"
	default:
		return "event"
	}
}

// categorize maps an event to a rate-limit category, mirroring the client's comment detection
// (a kind-1 note carrying the 'stiq-comment' marker is a comment, not a feed post).
func categorize(event *nostr.Event) category {
	switch event.Kind {
	case 1:
		if hasTag(event, "t", stiqCommentMarker) {
			return catComment
		}
		return catPost
	case 1111:
		return catComment
	case 42, 1311:
		return catChannel
	case 1059:
		return catDM
	default:
		return catNone
	}
}

// isBlindPost reports whether the event carries a per-post anti-spam token (the stiq_token tag),
// i.e. it was admitted by the membership token gate rather than as a bound-npub post.
func isBlindPost(event *nostr.Event) bool {
	for _, tag := range event.Tags {
		if len(tag) >= 2 && tag[0] == "stiq_token" {
			return true
		}
	}
	return false
}

func hasTag(event *nostr.Event, name, value string) bool {
	for _, tag := range event.Tags {
		if len(tag) >= 2 && tag[0] == name && tag[1] == value {
			return true
		}
	}
	return false
}
