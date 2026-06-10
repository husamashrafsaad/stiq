// Command stiq-relay is a whitelisted Nostr relay (PLAN.md Steps 2-3).
//
// At this stage it binds to localhost only and speaks plain WebSocket. The Tor v3
// hidden-service fronting and zero-logging hardening are added in Step 3; the relay
// itself never needs to know about Tor.
package main

import (
	"log"
	"net/http"
	"os"

	"github.com/stiq/relay/internal/config"
	"github.com/stiq/relay/internal/relayapp"
)

func main() {
	path := os.Getenv("STIQ_RELAY_CONFIG")
	if path == "" {
		path = "config.json"
	}

	cfg, err := config.Load(path)
	if err != nil {
		log.Fatalf("config: %v", err)
	}
	// Fail closed: never start an open relay by accident.
	if len(cfg.AllowedPubkeys) == 0 {
		log.Fatal("config: allowed_pubkeys is empty; refusing to start an open relay")
	}

	relay, _, err := relayapp.New(cfg)
	if err != nil {
		log.Fatalf("relay: %v", err)
	}

	log.Printf("stiq-relay listening on %s (localhost only; Tor fronting added in Step 3)", cfg.Listen)
	log.Printf("allow list: %d pubkey(s); permitted kinds %v", len(cfg.AllowedPubkeys), cfg.AllowedKinds)
	if err := http.ListenAndServe(cfg.Listen, relay); err != nil {
		log.Fatal(err)
	}
}
