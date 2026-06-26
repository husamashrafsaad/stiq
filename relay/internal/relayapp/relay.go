// Package relayapp wires the khatru relay together with the stiq policies and storage.
package relayapp

import (
	"context"
	"io"
	"log"

	"github.com/fiatjaf/eventstore/badger"
	"github.com/fiatjaf/eventstore/slicestore"
	"github.com/fiatjaf/khatru"
	"github.com/nbd-wtf/go-nostr"
	"github.com/nbd-wtf/go-nostr/nip11"

	"github.com/stiq/relay/internal/config"
	"github.com/stiq/relay/internal/membership"
	"github.com/stiq/relay/internal/policy"
	"github.com/stiq/relay/internal/ratelimit"
)

// New builds a khatru relay with the signature + membership policies and storage wired in.
//
// Admission (PLAN.md §3.3): verify the Nostr signature, then enforce membership — accept a
// one-time binding event carrying a valid credential, and accept normal events only from
// bound npubs. The relay never learns who a member is.
//
// Event storage is persistent (badger) when cfg.DataDir is set, otherwise in-memory. The
// returned close function releases the storage backend.
func New(cfg config.Config) (*khatru.Relay, func(), error) {
	relay := khatru.NewRelay()
	relay.Info.Name = "stiq-relay"
	relay.Info.Description = "Membership-gated Nostr relay (PLAN.md §3.3)"
	relay.Log = log.New(io.Discard, "", 0)

	// Advertise and enforce query limits (NIP-11 Limitation). MaxLimit caps the `limit`
	// field on incoming REQ filters so one subscription can't replay unbounded history.
	// DefaultLimit applies when the client sends no limit at all. Both are silently clamped
	// (OverwriteFilter), not rejected, so well-behaved clients aren't broken.
	if cfg.MaxLimit > 0 || cfg.DefaultLimit > 0 {
		lim := &nip11.RelayLimitationDocument{}
		if cfg.MaxLimit > 0 {
			lim.MaxLimit = cfg.MaxLimit
		}
		if cfg.DefaultLimit > 0 {
			lim.DefaultLimit = cfg.DefaultLimit
		}
		relay.Info.Limitation = lim

		maxLimit := cfg.MaxLimit
		defaultLimit := cfg.DefaultLimit
		relay.OverwriteFilter = append(relay.OverwriteFilter, func(_ context.Context, filter *nostr.Filter) {
			if defaultLimit > 0 && filter.Limit == 0 && !filter.LimitZero {
				filter.Limit = defaultLimit
			}
			if maxLimit > 0 && filter.Limit > maxLimit {
				filter.Limit = maxLimit
			}
		})
	}

	var closeFn func()
	var queryFn func(context.Context, nostr.Filter) (chan *nostr.Event, error)
	if cfg.DataDir != "" {
		db := &badger.BadgerBackend{Path: cfg.DataDir}
		if err := db.Init(); err != nil {
			return nil, nil, err
		}
		relay.StoreEvent = append(relay.StoreEvent, db.SaveEvent)
		relay.QueryEvents = append(relay.QueryEvents, db.QueryEvents)
		relay.DeleteEvent = append(relay.DeleteEvent, db.DeleteEvent)
		// NIP-45 COUNT: lets clients tally comments/reactions/etc. without pulling raw events
		// over Tor. Setting CountEvents also makes khatru advertise NIP-45 in its NIP-11 doc.
		relay.CountEvents = append(relay.CountEvents, db.CountEvents)
		queryFn = db.QueryEvents
		closeFn = func() { db.Close() }
	} else {
		db := &slicestore.SliceStore{}
		if err := db.Init(); err != nil {
			return nil, nil, err
		}
		relay.StoreEvent = append(relay.StoreEvent, db.SaveEvent)
		relay.QueryEvents = append(relay.QueryEvents, db.QueryEvents)
		relay.DeleteEvent = append(relay.DeleteEvent, db.DeleteEvent)
		relay.CountEvents = append(relay.CountEvents, db.CountEvents)
		queryFn = db.QueryEvents
		closeFn = func() { db.Close() }
	}

	issuers, err := config.ParseIssuerKeys(cfg.IssuerPublicKeys)
	if err != nil {
		return nil, nil, err
	}

	var memStore membership.Store
	if cfg.MembershipFile != "" {
		ms, err := membership.LoadMemStore(cfg.MembershipFile)
		if err != nil {
			return nil, nil, err
		}
		memStore = ms
	} else {
		memStore = membership.NewMemStore()
	}

	m := policy.NewMembership(issuers, memStore, cfg.AllowedKinds, cfg.PoWDifficulty)

	// Organizer moderation config (PLAN.md §3.4): the holder gates `stiq:` kind-30078 events
	// to the organizer key and tracks the latest roster + rate-limit policy. Organizers are
	// exempt from the membership gate so they can publish config without binding a credential.
	holder := policy.NewConfigHolder(cfg.OrganizerPubkeys)
	m.SetOrganizers(holder.Organizers())
	holder.LoadFrom(context.Background(), queryFn)

	// Per-user / global rate limiting (PLAN.md §3.4): bounds how much each member can write so
	// the relay can't grow without limit. Reads its caps live from the organizer's policy.
	limiter := ratelimit.New(holder)

	// Order matters: verify the signature first (so a binding event's npub is authentic),
	// then enforce membership, then the organizer-config gate, then rate limits.
	relay.RejectEvent = append(relay.RejectEvent,
		policy.RequireValidSignature,
		m.RejectEvent,
		holder.RejectEvent,
		limiter.RejectEvent,
	)
	// Anti-enumeration: discovery (profile/channel) queries must be scoped (§3.8).
	relay.RejectFilter = append(relay.RejectFilter, policy.RequireScopedDiscovery)

	return relay, closeFn, nil
}
