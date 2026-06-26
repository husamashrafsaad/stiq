package policy

import (
	"context"
	"testing"

	"github.com/nbd-wtf/go-nostr"
)

const orgPK = "organizer-pubkey"

func appData(pubkey, d string, content string, tags ...nostr.Tag) *nostr.Event {
	all := nostr.Tags{nostr.Tag{"d", d}}
	all = append(all, tags...)
	return &nostr.Event{Kind: KindAppData, PubKey: pubkey, Tags: all, Content: content}
}

func TestRosterFromOrganizer(t *testing.T) {
	h := NewConfigHolder([]string{orgPK})
	roster := appData(orgPK, dModerators, "", nostr.Tag{"p", "mod1"}, nostr.Tag{"p", "mod2"})
	if reject, msg := h.RejectEvent(context.Background(), roster); reject {
		t.Fatalf("organizer roster rejected: %s", msg)
	}
	if !h.IsModerator("mod1") || !h.IsModerator("mod2") {
		t.Fatal("roster pubkeys should be moderators")
	}
	if h.IsModerator("someone-else") {
		t.Fatal("non-listed pubkey must not be a moderator")
	}
}

func TestImpostorRosterRejected(t *testing.T) {
	h := NewConfigHolder([]string{orgPK})
	roster := appData("attacker", dModerators, "", nostr.Tag{"p", "attacker"})
	if reject, _ := h.RejectEvent(context.Background(), roster); !reject {
		t.Fatal("stiq config from a non-organizer must be rejected")
	}
	if h.IsModerator("attacker") {
		t.Fatal("rejected roster must not take effect")
	}
}

func TestNonStiqAppDataAllowedFromAnyone(t *testing.T) {
	h := NewConfigHolder([]string{orgPK})
	other := appData("alice", "my-app:prefs", "{}")
	if reject, _ := h.RejectEvent(context.Background(), other); reject {
		t.Fatal("non-stiq app data should not be gated")
	}
}

func TestLimitsParsed(t *testing.T) {
	h := NewConfigHolder([]string{orgPK})
	body := `{"posts":{"daily":20,"weekly":100},"dm_global_per_min":60,"exempt_moderators":true}`
	if reject, msg := h.RejectEvent(context.Background(), appData(orgPK, dLimits, body)); reject {
		t.Fatalf("limits event rejected: %s", msg)
	}
	l := h.Limits()
	if l.Posts.Daily != 20 || l.Posts.Weekly != 100 {
		t.Fatalf("unexpected post window: %+v", l.Posts)
	}
	if l.DMGlobalPerMin != 60 || !l.ExemptModerators {
		t.Fatalf("unexpected limits: %+v", l)
	}
}

func TestNoOrganizerConfigured(t *testing.T) {
	h := NewConfigHolder(nil)
	// With no organizer, a stiq config event from anyone is rejected (no trust root).
	if reject, _ := h.RejectEvent(context.Background(), appData("x", dLimits, "{}")); !reject {
		t.Fatal("with no organizer, stiq config must be rejected")
	}
}
