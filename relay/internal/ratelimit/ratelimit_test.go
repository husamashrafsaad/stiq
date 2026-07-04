package ratelimit

import (
	"context"
	"testing"
	"time"

	"github.com/nbd-wtf/go-nostr"

	"github.com/stiq/relay/internal/policy"
)

type fakeSource struct {
	limits policy.Limits
	mods   map[string]struct{}
}

func (f *fakeSource) Limits() policy.Limits { return f.limits }
func (f *fakeSource) IsModerator(pk string) bool {
	_, ok := f.mods[pk]
	return ok
}

func ev(kind int, pubkey string, tags ...nostr.Tag) *nostr.Event {
	return &nostr.Event{Kind: kind, PubKey: pubkey, Tags: nostr.Tags(tags)}
}

func TestPostDailyCap(t *testing.T) {
	src := &fakeSource{limits: policy.Limits{Posts: policy.Window{Daily: 2}}}
	l := New(src)
	for i := 0; i < 2; i++ {
		if reject, msg := l.RejectEvent(context.Background(), ev(1, "alice")); reject {
			t.Fatalf("post %d rejected: %s", i, msg)
		}
	}
	if reject, _ := l.RejectEvent(context.Background(), ev(1, "alice")); !reject {
		t.Fatal("3rd post should be rejected by daily cap")
	}
	// A different user is unaffected.
	if reject, _ := l.RejectEvent(context.Background(), ev(1, "bob")); reject {
		t.Fatal("bob should not be rate-limited by alice's activity")
	}
}

func TestDefaultLimitsBoundBoundNpubButNotBlind(t *testing.T) {
	// A limiter reading a fresh ConfigHolder (no stiq:limits published yet) must apply the non-zero
	// DEFAULT to bound-npub posts, so an unconfigured relay is not wide open — and must still NOT
	// limit blind posts (they carry a token and are bounded by TOKENS_PER_EPOCH instead).
	l := New(policy.NewConfigHolder([]string{"org"}))
	dailyCap := policy.DefaultLimits.Posts.Daily
	for i := 0; i < dailyCap; i++ {
		if reject, msg := l.RejectEvent(context.Background(), ev(1, "alice")); reject {
			t.Fatalf("bound-npub post %d should be within the default cap: %s", i, msg)
		}
	}
	if reject, _ := l.RejectEvent(context.Background(), ev(1, "alice")); !reject {
		t.Fatal("the post past the default daily cap should be rejected")
	}
	// Blind posts skip the limiter entirely, regardless of the default.
	for i := 0; i < dailyCap*3; i++ {
		if reject, _ := l.RejectEvent(context.Background(), ev(1, "throwaway", nostr.Tag{"stiq_token", "x"})); reject {
			t.Fatal("a blind post (carries stiq_token) must never be rate-limited")
		}
	}
}

func TestWeeklyCapAcrossDays(t *testing.T) {
	now := time.Unix(7*secondsPerDay, 0)
	src := &fakeSource{limits: policy.Limits{Posts: policy.Window{Weekly: 3}}}
	l := New(src)
	l.now = func() time.Time { return now }

	post := func() (bool, string) { return l.RejectEvent(context.Background(), ev(1, "alice")) }
	post()
	now = now.Add(24 * time.Hour)
	post()
	now = now.Add(24 * time.Hour)
	post()
	if reject, _ := post(); !reject {
		t.Fatal("4th post within 7 days should hit the weekly cap")
	}
	// Move 7 days past the first post; weekly window slides and admits again.
	now = now.Add(7 * 24 * time.Hour)
	if reject, msg := post(); reject {
		t.Fatalf("post should be admitted after the window slides: %s", msg)
	}
}

func TestCommentDetection(t *testing.T) {
	src := &fakeSource{limits: policy.Limits{Comments: policy.Window{Daily: 1}}}
	l := New(src)
	stiqComment := ev(1, "alice", nostr.Tag{"t", "stiq-comment"})
	if reject, _ := l.RejectEvent(context.Background(), stiqComment); reject {
		t.Fatal("first comment should pass")
	}
	if reject, _ := l.RejectEvent(context.Background(), ev(1111, "alice")); !reject {
		t.Fatal("kind-1111 comment should count against the comment cap and be rejected")
	}
	// Posts are a separate bucket — still allowed.
	if reject, _ := l.RejectEvent(context.Background(), ev(1, "alice")); reject {
		t.Fatal("a real post should not be limited by the comment cap")
	}
}

func TestModeratorExemption(t *testing.T) {
	src := &fakeSource{
		limits: policy.Limits{Posts: policy.Window{Daily: 1}, ExemptModerators: true},
		mods:   map[string]struct{}{"mod": {}},
	}
	l := New(src)
	for i := 0; i < 5; i++ {
		if reject, _ := l.RejectEvent(context.Background(), ev(1, "mod")); reject {
			t.Fatalf("moderator post %d should be exempt", i)
		}
	}
}

func TestDMGlobalCap(t *testing.T) {
	now := time.Unix(1000, 0)
	src := &fakeSource{limits: policy.Limits{DMGlobalPerMin: 2}}
	l := New(src)
	l.now = func() time.Time { return now }
	dm := func() (bool, string) { return l.RejectEvent(context.Background(), ev(1059, "ephemeral")) }
	dm()
	dm()
	if reject, _ := dm(); !reject {
		t.Fatal("3rd DM in a minute should hit the global cap")
	}
	// After a minute the window clears.
	now = now.Add(61 * time.Second)
	if reject, _ := dm(); reject {
		t.Fatal("DM should be admitted after the minute window clears")
	}
}

func TestUncappedCategoryAndPrune(t *testing.T) {
	src := &fakeSource{limits: policy.Limits{}} // everything unlimited
	l := New(src)
	now := time.Unix(40*secondsPerDay, 0)
	l.now = func() time.Time { return now }
	for i := 0; i < 10; i++ {
		if reject, _ := l.RejectEvent(context.Background(), ev(1, "alice")); reject {
			t.Fatal("uncapped posts must never be rejected")
		}
	}
	// With a cap set and the clock far in the future, old buckets should have been pruned so
	// they don't count toward the monthly window.
	src.limits = policy.Limits{Posts: policy.Window{Monthly: 1}}
	now = now.Add(40 * 24 * time.Hour)
	if reject, msg := l.RejectEvent(context.Background(), ev(1, "alice")); reject {
		t.Fatalf("stale buckets should have been pruned: %s", msg)
	}
}
