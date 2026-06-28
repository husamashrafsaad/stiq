// Command stiq-relay is a whitelisted Nostr relay (PLAN.md Steps 2-3).
//
// The relay binds to a loopback interface only and speaks plain WebSocket. It is meant to
// be fronted by a Tor v3 hidden service that forwards onion traffic to this local port
// (see deploy/). The relay process never needs to know about Tor.
//
// Zero logging (PLAN.md §3.2): by default the relay writes no connection/address logs.
// Set STIQ_RELAY_DEBUG_LOG=1 to surface startup diagnostics on stderr during development.
package main

import (
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"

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
	// Fail closed: without an issuer key the relay cannot verify membership, so it would
	// be open. Refuse to start.
	if len(cfg.IssuerPublicKeys) == 0 {
		log.Fatal("config: issuer_public_keys is empty; refusing to start an unverifiable relay")
	}
	// Fail closed: never bind a public interface. The relay is reachable only via Tor.
	if os.Getenv("STIQ_RELAY_ALLOW_PUBLIC_BIND") != "1" {
		if err := config.LoopbackOnly(cfg.Listen); err != nil {
			log.Fatalf("config: %v (set STIQ_RELAY_ALLOW_PUBLIC_BIND=1 only for isolated testing)", err)
		}
	}

	relay, closeStore, reloader, err := relayapp.New(cfg)
	if err != nil {
		log.Fatalf("relay: %v", err)
	}
	defer closeStore()

	if os.Getenv("STIQ_RELAY_DEBUG_LOG") == "1" {
		storage := "in-memory (ephemeral)"
		if cfg.DataDir != "" {
			storage = cfg.DataDir
		}
		log.Printf("stiq-relay listening on %s (loopback only; front with Tor)", cfg.Listen)
		log.Printf("issuer keys: %d; kinds %v; storage: %s",
			len(cfg.IssuerPublicKeys), cfg.AllowedKinds, storage)
	}

	// SIGHUP hot-reload: re-read config.json and atomically update the mutable fields
	// (organizer_pubkeys, rate limits, max_tags_per_post). Fields that require a restart
	// (listen address, issuer keys, storage path) are intentionally ignored.
	go func() {
		ch := make(chan os.Signal, 1)
		signal.Notify(ch, syscall.SIGHUP)
		for range ch {
			newCfg, err := config.Load(path)
			if err != nil {
				log.Printf("sighup: config reload failed: %v (keeping current config)", err)
				continue
			}
			reloader.Apply(newCfg)
			log.Printf("sighup: config reloaded (organizer_pubkeys=%d)", len(newCfg.OrganizerPubkeys))
		}
	}()

	mux := http.NewServeMux()
	// /health — loopback-only liveness check for systemd/monitoring; no auth needed since
	// the listener is on 127.0.0.1 only (enforced above by LoopbackOnly).
	mux.HandleFunc("/health", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/plain")
		fmt.Fprintln(w, "ok")
	})
	// Everything else (WebSocket upgrades + NIP-11 GET) goes to khatru.
	mux.Handle("/", relay)

	if err := http.ListenAndServe(cfg.Listen, mux); err != nil {
		log.Fatal(err)
	}
}
