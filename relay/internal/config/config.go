// Package config loads the relay's issuer keys, membership store path, and listen address.
package config

import (
	"crypto/rsa"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"net"
	"os"
)

// DefaultAllowedKinds are the event kinds the relay accepts from bound members:
// kind 1 (posts), 7 (reactions/votes), 1111 (NIP-22 comments), 1984 (NIP-56 reports).
// kind 1059 (NIP-17 DM gift wrap) is deliberately excluded pending PLAN.md §4.1 / Step 16.
// The membership-binding kind is handled by the policy, not this list.
var DefaultAllowedKinds = []int{1, 7, 1111, 1984}

// Config is the on-disk relay configuration.
type Config struct {
	Listen string `json:"listen"`
	// PEM-encoded RSA issuer public keys (PLAN.md §3.3). A member's credential must verify
	// under one of these. Multiple keys support issuer-key rotation.
	IssuerPublicKeys []string `json:"issuer_public_keys"`
	AllowedKinds     []int    `json:"allowed_kinds"`
	// DataDir, when set, enables persistent event storage (badger).
	DataDir string `json:"data_dir"`
	// MembershipFile persists the spent-token and bound-npub sets. Empty = in-memory only.
	MembershipFile string `json:"membership_file"`
	// PoWDifficulty is the NIP-13 leading-zero-bit difficulty required on kind-1059 gift
	// wraps (NIP-17 DMs). 0 disables DMs (PLAN.md §4.1).
	PoWDifficulty int `json:"pow_difficulty"`
}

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
	return c, nil
}

// ParseIssuerKeys decodes the PEM-encoded issuer public keys into RSA keys.
func ParseIssuerKeys(pems []string) ([]*rsa.PublicKey, error) {
	keys := make([]*rsa.PublicKey, 0, len(pems))
	for i, p := range pems {
		block, _ := pem.Decode([]byte(p))
		if block == nil {
			return nil, fmt.Errorf("issuer key %d: not valid PEM", i)
		}
		pub, err := x509.ParsePKIXPublicKey(block.Bytes)
		if err != nil {
			return nil, fmt.Errorf("issuer key %d: %w", i, err)
		}
		rsaPub, ok := pub.(*rsa.PublicKey)
		if !ok {
			return nil, fmt.Errorf("issuer key %d: not an RSA key", i)
		}
		keys = append(keys, rsaPub)
	}
	return keys, nil
}

// LoopbackOnly returns an error unless listen binds a loopback interface. The relay must
// be reachable ONLY through the Tor hidden service (PLAN.md §3.1).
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
