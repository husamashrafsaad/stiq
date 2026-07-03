package policy

import (
	"context"
	"log"
	"time"

	"github.com/nbd-wtf/go-nostr"

	"github.com/stiq/relay/internal/groups"
)

// GroupGuard enforces NIP-29 on the request path:
//   - management events (9000-9007, 9021, 9022) are validated + applied to group state, and on
//     acceptance the relay (re)emits the 39000-39003 replaceable state events, signed by the
//     relay key;
//   - chat events (kind 9/11/12) are admitted only from members of the `h`-tagged group;
//   - the relay-managed state kinds (39000-39003) are rejected from clients — only the relay
//     itself writes them (directly, bypassing this hook), so a member can't forge group state.
//
// It runs AFTER the signature + membership checks, so by the time an event reaches here it is a
// validly-signed event from a bound relay member.
type GroupGuard struct {
	store       *groups.Store
	relaySK     string
	relayPK     string
	saveEvent   func(*nostr.Event)
	queryEvents func(context.Context, nostr.Filter) (chan *nostr.Event, error)
	deleteEvent func(context.Context, *nostr.Event) error
	now         func() nostr.Timestamp
}

// NewGroupGuard builds a guard. saveEvent stores a relay-generated state event via the same
// backend as member events (called for each 39000-39003 emit). queryEvents/deleteEvent give the
// guard read+delete access to that backend so a deleted group's state events can be purged;
// either may be nil, in which case purging is skipped. relaySK/relayPK may be empty in degraded
// setups, in which case state emission is skipped but enforcement still applies.
func NewGroupGuard(store *groups.Store, relaySK, relayPK string, saveEvent func(*nostr.Event),
	queryEvents func(context.Context, nostr.Filter) (chan *nostr.Event, error),
	deleteEvent func(context.Context, *nostr.Event) error) *GroupGuard {
	return &GroupGuard{
		store:       store,
		relaySK:     relaySK,
		relayPK:     relayPK,
		saveEvent:   saveEvent,
		queryEvents: queryEvents,
		deleteEvent: deleteEvent,
		now:         nostr.Now,
	}
}

// RejectEvent is a khatru RejectEvent hook implementing the rules above. Non-group kinds pass
// through untouched, so the feed and NIP-53 channels are unaffected.
func (gg *GroupGuard) RejectEvent(_ context.Context, event *nostr.Event) (reject bool, msg string) {
	switch {
	case groups.IsStateKind(event.Kind):
		// Group state is relay-managed; clients may never publish it.
		return true, "blocked: group state (39000-39005) is relay-managed"

	case groups.IsManagementKind(event.Kind):
		reject, msg = gg.store.Apply(event)
		if !reject {
			if event.Kind == groups.KindDeleteGroup {
				// The group is gone from the store, so StateEvents returns nil and a re-emit
				// can't overwrite anything — actively purge its 39000-39005 events instead,
				// or they'd be served forever for a group that no longer exists.
				gg.purgeState(groups.GroupID(event))
			} else {
				gg.emitState(groups.GroupID(event))
			}
		}
		return reject, msg

	case event.Kind == groups.KindReaction && groups.GroupID(event) != "":
		// A kind-7 reaction carrying an `h` tag is a group reaction; one without `h` is a feed
		// reaction and falls through untouched (handled by the default branch below).
		return gg.guardGroupEvent(event)

	case groups.IsChatKind(event.Kind):
		return gg.guardGroupEvent(event)

	default:
		return false, ""
	}
}

// guardGroupEvent enforces membership, broadcast admin-only posting (B2), and per-post
// interaction gating (C3) for group chat/thread/reply/reaction events.
func (gg *GroupGuard) guardGroupEvent(event *nostr.Event) (reject bool, msg string) {
	groupID := groups.GroupID(event)
	if groupID == "" {
		return true, "blocked: group chat event missing h tag"
	}
	if !gg.store.Exists(groupID) {
		return true, "blocked: unknown group"
	}
	if !gg.store.IsMember(groupID, event.PubKey) {
		return true, "blocked: not a member of this group"
	}

	isAdmin := gg.store.IsAdmin(groupID, event.PubKey)
	if !gg.store.IsBroadcast(groupID) {
		// Normal group: members may post/reply/react freely.
		return false, ""
	}

	// Broadcast channel rules. Admins are always allowed.
	if isAdmin {
		return false, ""
	}

	switch event.Kind {
	case groups.KindChat, groups.KindThread:
		// Top-level posts are admins-only in a broadcast channel.
		return true, "blocked: broadcast channel — only admins may post"
	case groups.KindThreadReply:
		// Audience comments allowed only if the parent post has comments opened.
		parent := groups.ETag(event)
		if parent == "" || !gg.store.InteractionState(groupID, parent).Comments {
			return true, "blocked: comments are closed on this post"
		}
		return false, ""
	case groups.KindReaction:
		// Audience reactions allowed only if the target post has reactions opened.
		target := groups.ETag(event)
		if target == "" || !gg.store.InteractionState(groupID, target).Reactions {
			return true, "blocked: reactions are closed on this post"
		}
		return false, ""
	}
	return false, ""
}

// emitState signs and stores the group's current 39000-39003 state (best-effort).
func (gg *GroupGuard) emitState(groupID string) {
	if groupID == "" || gg.relaySK == "" || gg.saveEvent == nil {
		return
	}
	for _, tmpl := range gg.store.StateEvents(groupID, gg.now()) {
		e := tmpl
		if err := e.Sign(gg.relaySK); err != nil {
			log.Printf("groups: emitState kind-%d sign failed: %v — retrying", e.Kind, err)
			time.Sleep(500 * time.Millisecond)
			if err2 := e.Sign(gg.relaySK); err2 != nil {
				log.Printf("groups: emitState kind-%d retry failed: %v (state may be stale)", e.Kind, err2)
				continue
			}
		}
		gg.saveEvent(&e)
	}
}

// purgeState deletes the group's relay-generated 39000-39005 state events from the backend
// after the group itself has been deleted (best-effort). 39000-39004 carry the group id in
// their `d` tag; the per-post 39005 events use `d` = "<group>:<post>" but always carry the
// group id in an `h` tag, so two filters cover all six kinds.
func (gg *GroupGuard) purgeState(groupID string) {
	if groupID == "" || gg.queryEvents == nil || gg.deleteEvent == nil {
		return
	}
	ctx := context.Background()
	filters := []nostr.Filter{
		{
			Kinds: []int{groups.KindMetadata, groups.KindAdmins, groups.KindMembers,
				groups.KindRoles, groups.KindPending},
			Tags: nostr.TagMap{"d": []string{groupID}},
		},
		{
			Kinds: []int{groups.KindPostState},
			Tags:  nostr.TagMap{"h": []string{groupID}},
		},
	}
	for _, filter := range filters {
		ch, err := gg.queryEvents(ctx, filter)
		if err != nil {
			log.Printf("groups: purgeState query kinds %v failed: %v (stale state may linger)", filter.Kinds, err)
			continue
		}
		for ev := range ch {
			if err := gg.deleteEvent(ctx, ev); err != nil {
				log.Printf("groups: purgeState delete kind-%d %s failed: %v", ev.Kind, ev.ID, err)
			}
		}
	}
}

// groupQueryKinds are the kinds whose REQ filters must be scoped to a specific group (or
// author/id), to prevent enumerating all group content with a firehose query.
var groupQueryKinds = map[int]struct{}{
	groups.KindChat: {}, groups.KindThread: {}, groups.KindThreadReply: {},
	groups.KindMetadata: {}, groups.KindAdmins: {}, groups.KindMembers: {},
	groups.KindRoles: {}, groups.KindPending: {}, groups.KindPostState: {},
}

// RequireScopedGroupQuery is a khatru RejectFilter hook: a query touching group kinds must name
// a group (`#h` or `#d`), an author, or specific ids. Other kinds (feed, NIP-53) are unaffected.
func RequireScopedGroupQuery(_ context.Context, filter nostr.Filter) (reject bool, msg string) {
	touches := false
	for _, k := range filter.Kinds {
		if _, ok := groupQueryKinds[k]; ok {
			touches = true
			break
		}
	}
	if !touches {
		return false, ""
	}
	if len(filter.Authors) > 0 || len(filter.IDs) > 0 ||
		len(filter.Tags["h"]) > 0 || len(filter.Tags["d"]) > 0 {
		return false, ""
	}
	return true, "blocked: group queries must specify a group (h/d), author, or id"
}
