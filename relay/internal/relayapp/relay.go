// Package relayapp wires the khatru relay together with the stiq policies and storage.
package relayapp

import (
	"io"
	"log"

	"github.com/fiatjaf/eventstore/badger"
	"github.com/fiatjaf/eventstore/slicestore"
	"github.com/fiatjaf/khatru"

	"github.com/stiq/relay/internal/config"
	"github.com/stiq/relay/internal/policy"
)

// New builds a khatru relay with the signature + whitelist policies and storage wired in.
//
// Storage is persistent (badger) when cfg.DataDir is set, otherwise in-memory.
// The returned close function releases the storage backend.
//
// Zero logging (PLAN.md §3.2): the relay logger is discarded by default so no connection
// or address information is ever written. Set STIQ_RELAY_DEBUG_LOG=1 (handled in main) to
// route logs to stderr during development only.
func New(cfg config.Config) (*khatru.Relay, func(), error) {
	relay := khatru.NewRelay()
	relay.Info.Name = "stiq-relay"
	relay.Info.Description = "Whitelisted Nostr relay (PLAN.md Steps 2-3)"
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

	wl := policy.New(cfg.AllowedPubkeys, cfg.AllowedKinds)
	// Order matters: verify the signature first, then enforce the allow list, so a
	// forged event can never impersonate an authorized key.
	relay.RejectEvent = append(relay.RejectEvent,
		policy.RequireValidSignature,
		wl.RejectEvent,
	)

	return relay, closeFn, nil
}
