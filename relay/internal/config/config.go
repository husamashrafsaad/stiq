// Package config loads the relay's allow list and listen address.
package config

import (
	"encoding/json"
	"fmt"
	"net"
	"os"
	"strings"

	"github.com/nbd-wtf/go-nostr/nip19"
)

// DefaultAllowedKinds are the event kinds the relay accepts at this stage (PLAN.md Step 2):
// kind 1 (posts), 7 (reactions/votes), 1111 (NIP-22 comments), 1984 (NIP-56 reports).
// kind 1059 (NIP-17 DM gift wrap) is deliberately excluded pending PLAN.md §4.1 / Step 16.
var DefaultAllowedKinds = []int{1, 7, 1111, 1984}

// Config is the on-disk relay configuration.
type Config struct {
	Listen         string   `json:"listen"`
	AllowedPubkeys []string `json:"allowed_pubkeys"`
	AllowedKinds   []int    `json:"allowed_kinds"`
	// DataDir, when set, enables persistent storage (badger) at that path. Empty means
	// in-memory only (events are lost on restart).
	DataDir string `json:"data_dir"`
}

// LoopbackOnly returns an error unless listen binds a loopback interface. The relay must
// be reachable ONLY through the Tor hidden service (PLAN.md §3.1): it binds localhost and
// Tor forwards onion traffic to it locally. Binding a public interface would expose the
// relay to clearnet, so the process refuses to start in that case (fail closed).
func LoopbackOnly(listen string) error {
	host, _, err := net.SplitHostPort(listen)
	if err != nil {
		return fmt.Errorf("invalid listen address %q: %w", listen, err)
	}
	if host == "" {
		return fmt.Errorf("listen address %q must specify a loopback host", listen)
	}
	if host == "localhost" {
		return nil
	}
	ip := net.ParseIP(host)
	if ip == nil {
		return fmt.Errorf("listen host %q is not an IP address", host)
	}
	if !ip.IsLoopback() {
		return fmt.Errorf("listen host %q is not loopback; the relay must be reachable only via Tor", host)
	}
	return nil
}

// Load reads and normalizes the config file. Any npub entries are decoded to hex so the
// allow list can be maintained in human-friendly bech32 form.
func Load(path string) (Config, error) {
	var c Config
	data, err := os.ReadFile(path)
	if err != nil {
		return c, fmt.Errorf("read config: %w", err)
	}
	if err := json.Unmarshal(data, &c); err != nil {
		return c, fmt.Errorf("parse config: %w", err)
	}
	if c.Listen == "" {
		c.Listen = "127.0.0.1:3334"
	}
	if len(c.AllowedKinds) == 0 {
		c.AllowedKinds = DefaultAllowedKinds
	}
	pubkeys, err := normalizePubkeys(c.AllowedPubkeys)
	if err != nil {
		return c, err
	}
	c.AllowedPubkeys = pubkeys
	return c, nil
}

// normalizePubkeys converts npub entries to 32-byte hex and lowercases hex entries.
func normalizePubkeys(in []string) ([]string, error) {
	out := make([]string, 0, len(in))
	for _, entry := range in {
		entry = strings.TrimSpace(entry)
		if entry == "" {
			continue
		}
		if strings.HasPrefix(entry, "npub1") {
			prefix, value, err := nip19.Decode(entry)
			if err != nil || prefix != "npub" {
				return nil, fmt.Errorf("invalid npub %q: %w", entry, err)
			}
			hex, ok := value.(string)
			if !ok {
				return nil, fmt.Errorf("invalid npub payload for %q", entry)
			}
			out = append(out, hex)
			continue
		}
		out = append(out, strings.ToLower(entry))
	}
	return out, nil
}
