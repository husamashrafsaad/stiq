// Package relayapp wires the khatru relay together with the stiq policies and storage.
package relayapp

import (
	"github.com/fiatjaf/eventstore/slicestore"
	"github.com/fiatjaf/khatru"

	"github.com/stiq/relay/internal/config"
	"github.com/stiq/relay/internal/policy"
)

// New builds a khatru relay with the signature + whitelist policies wired in.
//
// Storage is in-memory (slicestore) at this stage. A persistent backend and the Tor v3
// hidden-service fronting (with zero logging) land in PLAN.md Step 3.
func New(cfg config.Config) (*khatru.Relay, *slicestore.SliceStore, error) {
	relay := khatru.NewRelay()
	relay.Info.Name = "stiq-relay"
	relay.Info.Description = "Whitelisted Nostr relay (PLAN.md Steps 2-3)"

	db := &slicestore.SliceStore{}
	if err := db.Init(); err != nil {
		return nil, nil, err
	}
	relay.StoreEvent = append(relay.StoreEvent, db.SaveEvent)
	relay.QueryEvents = append(relay.QueryEvents, db.QueryEvents)
	relay.DeleteEvent = append(relay.DeleteEvent, db.DeleteEvent)

	wl := policy.New(cfg.AllowedPubkeys, cfg.AllowedKinds)
	// Order matters: verify the signature first, then enforce the allow list, so a
	// forged event can never impersonate an authorized key.
	relay.RejectEvent = append(relay.RejectEvent,
		policy.RequireValidSignature,
		wl.RejectEvent,
	)

	return relay, db, nil
}
