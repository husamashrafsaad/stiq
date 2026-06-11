// Package relayapp wires the khatru relay together with the stiq policies and storage.
package relayapp

import (
	"io"
	"log"

	"github.com/fiatjaf/eventstore/badger"
	"github.com/fiatjaf/eventstore/slicestore"
	"github.com/fiatjaf/khatru"

	"github.com/stiq/relay/internal/config"
	"github.com/stiq/relay/internal/membership"
	"github.com/stiq/relay/internal/policy"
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

	var closeFn func()
	if cfg.DataDir != "" {
		db := &badger.BadgerBackend{Path: cfg.DataDir}
		if err := db.Init(); err != nil {
			return nil, nil, err
		}
		relay.StoreEvent = append(relay.StoreEvent, db.SaveEvent)
		relay.QueryEvents = append(relay.QueryEvents, db.QueryEvents)
		relay.DeleteEvent = append(relay.DeleteEvent, db.DeleteEvent)
		closeFn = func() { db.Close() }
	} else {
		db := &slicestore.SliceStore{}
		if err := db.Init(); err != nil {
			return nil, nil, err
		}
		relay.StoreEvent = append(relay.StoreEvent, db.SaveEvent)
		relay.QueryEvents = append(relay.QueryEvents, db.QueryEvents)
		relay.DeleteEvent = append(relay.DeleteEvent, db.DeleteEvent)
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
	// Order matters: verify the signature first (so a binding event's npub is authentic),
	// then enforce membership.
	relay.RejectEvent = append(relay.RejectEvent,
		policy.RequireValidSignature,
		m.RejectEvent,
	)
	// Anti-enumeration: discovery (profile/channel) queries must be scoped (§3.8).
	relay.RejectFilter = append(relay.RejectFilter, policy.RequireScopedDiscovery)

	return relay, closeFn, nil
}
