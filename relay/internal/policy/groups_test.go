package policy

import (
	"context"
	"testing"

	"github.com/nbd-wtf/go-nostr"

	"github.com/stiq/relay/internal/groups"
)

const (
	gOwner  = "1111111111111111111111111111111111111111111111111111111111111111"
	gMember = "2222222222222222222222222222222222222222222222222222222222222222"
	gRando  = "3333333333333333333333333333333333333333333333333333333333333333"
)

func tag(name string, rest ...string) nostr.Tag {
	return nostr.Tag(append([]string{name}, rest...))
}

// newGuard returns a guard plus a slice capturing every relay-emitted state event.
func newGuard() (*GroupGuard, *[]nostr.Event) {
	sk := nostr.GeneratePrivateKey()
	pk, _ := nostr.GetPublicKey(sk)
	emitted := &[]nostr.Event{}
	g := NewGroupGuard(groups.NewStore(), sk, pk, func(e *nostr.Event) {
		*emitted = append(*emitted, *e)
	}, nil, nil)
	return g, emitted
}

func reject(g *GroupGuard, e *nostr.Event) (bool, string) {
	return g.RejectEvent(context.Background(), e)
}

func TestCreateGroupEmitsSignedState(t *testing.T) {
	g, emitted := newGuard()
	if r, msg := reject(g, &nostr.Event{Kind: groups.KindCreateGroup, PubKey: gOwner, Tags: nostr.Tags{tag("h", "g1")}}); r {
		t.Fatalf("create should be accepted: %s", msg)
	}
	if len(*emitted) != 5 {
		t.Fatalf("expected 5 emitted state events, got %d", len(*emitted))
	}
	for _, e := range *emitted {
		if e.Sig == "" || e.ID == "" {
			t.Fatal("emitted state events must be signed")
		}
		if ok, _ := e.CheckSignature(); !ok {
			t.Fatal("emitted state event signature must verify")
		}
	}
}

func TestGroupChatMemberAdmitNonMemberReject(t *testing.T) {
	g, _ := newGuard()
	reject(g, &nostr.Event{Kind: groups.KindCreateGroup, PubKey: gOwner, Tags: nostr.Tags{tag("h", "g1"), tag("closed")}})

	// Owner (a member) may chat.
	if r, msg := reject(g, &nostr.Event{Kind: groups.KindChat, PubKey: gOwner, Tags: nostr.Tags{tag("h", "g1")}}); r {
		t.Fatalf("owner chat should be accepted: %s", msg)
	}
	// A non-member may not.
	if r, _ := reject(g, &nostr.Event{Kind: groups.KindChat, PubKey: gRando, Tags: nostr.Tags{tag("h", "g1")}}); !r {
		t.Fatal("non-member chat must be rejected")
	}
}

func TestKickedUserCannotChat(t *testing.T) {
	g, _ := newGuard()
	reject(g, &nostr.Event{Kind: groups.KindCreateGroup, PubKey: gOwner, Tags: nostr.Tags{tag("h", "g1")}})
	reject(g, &nostr.Event{Kind: groups.KindAddUser, PubKey: gOwner, Tags: nostr.Tags{tag("h", "g1"), tag("p", gMember)}})

	// Member can chat...
	if r, _ := reject(g, &nostr.Event{Kind: groups.KindChat, PubKey: gMember, Tags: nostr.Tags{tag("h", "g1")}}); r {
		t.Fatal("member should be able to chat before the kick")
	}
	// ...owner kicks them...
	reject(g, &nostr.Event{Kind: groups.KindRemoveUser, PubKey: gOwner, Tags: nostr.Tags{tag("h", "g1"), tag("p", gMember)}})
	// ...now their chat is rejected (this is the end-to-end proof the kick takes effect).
	if r, _ := reject(g, &nostr.Event{Kind: groups.KindChat, PubKey: gMember, Tags: nostr.Tags{tag("h", "g1")}}); !r {
		t.Fatal("kicked user chat must be rejected")
	}
}

func TestChatToUnknownGroupRejected(t *testing.T) {
	g, _ := newGuard()
	if r, _ := reject(g, &nostr.Event{Kind: groups.KindChat, PubKey: gOwner, Tags: nostr.Tags{tag("h", "ghost")}}); !r {
		t.Fatal("chat to a non-existent group must be rejected")
	}
}

func TestMemberCannotForgeGroupState(t *testing.T) {
	g, _ := newGuard()
	reject(g, &nostr.Event{Kind: groups.KindCreateGroup, PubKey: gOwner, Tags: nostr.Tags{tag("h", "g1")}})
	// A member trying to publish a 39002 member-list must be rejected outright.
	if r, msg := reject(g, &nostr.Event{Kind: groups.KindMembers, PubKey: gOwner, Tags: nostr.Tags{tag("d", "g1")}}); !r {
		t.Fatalf("member-submitted group state must be rejected, got accept: %s", msg)
	}
}

func TestNonGroupEventPassesThrough(t *testing.T) {
	g, _ := newGuard()
	// A normal feed post (kind 1) is none of the guard's business.
	if r, _ := reject(g, &nostr.Event{Kind: 1, PubKey: gRando}); r {
		t.Fatal("non-group event must pass through the guard")
	}
}

func TestBroadcastGatesTopLevelPostsToAdmins(t *testing.T) {
	g, _ := newGuard()
	reject(g, &nostr.Event{Kind: groups.KindCreateGroup, PubKey: gOwner, Tags: nostr.Tags{tag("h", "g1"), tag("broadcast"), tag("open")}})
	// gMember joins the open broadcast channel as audience.
	reject(g, &nostr.Event{Kind: groups.KindJoinRequest, PubKey: gMember, Tags: nostr.Tags{tag("h", "g1")}})

	// Admin (owner) can post.
	if r, msg := reject(g, &nostr.Event{Kind: groups.KindChat, PubKey: gOwner, Tags: nostr.Tags{tag("h", "g1")}}); r {
		t.Fatalf("admin kind-9 should be accepted in broadcast: %s", msg)
	}
	// Audience cannot post a top-level message.
	if r, msg := reject(g, &nostr.Event{Kind: groups.KindChat, PubKey: gMember, Tags: nostr.Tags{tag("h", "g1")}}); !r {
		t.Fatal("audience kind-9 must be rejected in broadcast")
	} else if msg == "" {
		t.Fatal("expected a reject message")
	}

	// Promote gMember to admin → now they can post.
	reject(g, &nostr.Event{Kind: groups.KindAddUser, PubKey: gOwner, Tags: nostr.Tags{tag("h", "g1"), tag("p", gMember, groups.RoleAdmin)}})
	if r, msg := reject(g, &nostr.Event{Kind: groups.KindChat, PubKey: gMember, Tags: nostr.Tags{tag("h", "g1")}}); r {
		t.Fatalf("promoted admin kind-9 should be accepted: %s", msg)
	}
}

func TestNonBroadcastGroupUnaffectedByGate(t *testing.T) {
	g, _ := newGuard()
	reject(g, &nostr.Event{Kind: groups.KindCreateGroup, PubKey: gOwner, Tags: nostr.Tags{tag("h", "g1"), tag("open")}})
	reject(g, &nostr.Event{Kind: groups.KindJoinRequest, PubKey: gMember, Tags: nostr.Tags{tag("h", "g1")}})
	// A plain member may post freely in a normal group.
	if r, msg := reject(g, &nostr.Event{Kind: groups.KindChat, PubKey: gMember, Tags: nostr.Tags{tag("h", "g1")}}); r {
		t.Fatalf("member post in normal group should be accepted: %s", msg)
	}
}

func TestBroadcastPerPostCommentAndReactionGating(t *testing.T) {
	g, _ := newGuard()
	reject(g, &nostr.Event{Kind: groups.KindCreateGroup, PubKey: gOwner, Tags: nostr.Tags{tag("h", "g1"), tag("broadcast"), tag("open")}})
	reject(g, &nostr.Event{Kind: groups.KindJoinRequest, PubKey: gMember, Tags: nostr.Tags{tag("h", "g1")}})

	// Audience comment on a closed post → rejected.
	if r, msg := reject(g, &nostr.Event{Kind: groups.KindThreadReply, PubKey: gMember, Tags: nostr.Tags{tag("h", "g1"), tag("e", "postA")}}); !r {
		t.Fatal("audience comment on a closed post must be rejected")
	} else if msg == "" {
		t.Fatal("expected reject message")
	}
	// Audience reaction on a closed post → rejected.
	if r, _ := reject(g, &nostr.Event{Kind: groups.KindReaction, PubKey: gMember, Tags: nostr.Tags{tag("h", "g1"), tag("e", "postA")}}); !r {
		t.Fatal("audience reaction on a closed post must be rejected")
	}

	// Admin opens comments on postA (only).
	reject(g, &nostr.Event{Kind: groups.KindSetInteractions, PubKey: gOwner, Tags: nostr.Tags{tag("h", "g1"), tag("e", "postA"), tag("comments", "1"), tag("reactions", "0")}})

	// Now an audience comment on postA is accepted.
	if r, msg := reject(g, &nostr.Event{Kind: groups.KindThreadReply, PubKey: gMember, Tags: nostr.Tags{tag("h", "g1"), tag("e", "postA")}}); r {
		t.Fatalf("audience comment on an opened post should be accepted: %s", msg)
	}
	// But a reaction on postA is still closed.
	if r, _ := reject(g, &nostr.Event{Kind: groups.KindReaction, PubKey: gMember, Tags: nostr.Tags{tag("h", "g1"), tag("e", "postA")}}); !r {
		t.Fatal("reaction should still be closed on postA")
	}
	// And a comment on a different (closed) post is rejected.
	if r, _ := reject(g, &nostr.Event{Kind: groups.KindThreadReply, PubKey: gMember, Tags: nostr.Tags{tag("h", "g1"), tag("e", "postB")}}); !r {
		t.Fatal("comment on a different closed post must be rejected")
	}

	// Admin may always comment/react regardless of gate.
	if r, _ := reject(g, &nostr.Event{Kind: groups.KindReaction, PubKey: gOwner, Tags: nostr.Tags{tag("h", "g1"), tag("e", "postB")}}); r {
		t.Fatal("admin reaction must always be allowed")
	}
}

func TestFeedReactionWithoutHTagPassesThrough(t *testing.T) {
	g, _ := newGuard()
	// A kind-7 with no h tag is a feed reaction; the group guard must not touch it.
	if r, _ := reject(g, &nostr.Event{Kind: groups.KindReaction, PubKey: gRando, Tags: nostr.Tags{tag("e", "somefeedpost")}}); r {
		t.Fatal("feed reaction (no h tag) must pass through the group guard")
	}
}

func TestRequireScopedGroupQuery(t *testing.T) {
	// Unscoped query touching group chat is rejected.
	if r, _ := RequireScopedGroupQuery(context.Background(), nostr.Filter{Kinds: []int{groups.KindChat}}); !r {
		t.Fatal("unscoped group-chat query must be rejected")
	}
	// Scoped by h tag is allowed.
	scoped := nostr.Filter{Kinds: []int{groups.KindChat}, Tags: nostr.TagMap{"h": []string{"g1"}}}
	if r, _ := RequireScopedGroupQuery(context.Background(), scoped); r {
		t.Fatal("h-scoped group-chat query must be allowed")
	}
	// A normal feed query is unaffected.
	if r, _ := RequireScopedGroupQuery(context.Background(), nostr.Filter{Kinds: []int{1, 7}}); r {
		t.Fatal("feed query must not be touched by the group filter")
	}
}
