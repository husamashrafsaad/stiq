package relayapp

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/pem"

	"github.com/stiq/relay/internal/config"
	"github.com/stiq/relay/internal/policy"
)

// StiqCapabilities builds the stiq-specific capability block advertised inside the relay's NIP-11
// document under the "stiq-capabilities" key (see the NIP-11 interceptor in main.go). It lets a
// stiq client discover — before it publishes anything — which stiq extensions this relay enforces
// (blind_required, weight-pricing, private-group read auth), the effective PoW bars, whether token
// domain separation is active, the issuer-key fingerprints to pin, the accepted event kinds, and
// the reject-code vocabulary version. It is purely descriptive: it changes no admission behaviour,
// exposes no per-member state, and a generic Nostr client simply ignores the extra key. It is built
// from the LIVE config (Reloader.Config) so it reflects SIGHUP hot-reloads.
//
// The returned map marshals to this exact shape:
//
//	{
//	  "schema_version": <int>,
//	  "enforced": { "blind_required": <bool>, "bytes_per_token": <int>, "private_group_read_auth": <bool> },
//	  "pow": { "enroll": <int>, "dm": <int> },
//	  "token_domain_sep": <bool>,
//	  "issuer_key_fingerprints": { "enroll": [<string>...], "posting": [...], "binding": [...] },
//	  "allowed_kinds": [<int>...],
//	  "reject_codes_version": <int>
//	}
func StiqCapabilities(cfg *config.Config) map[string]any {
	// Effective enroll PoW: EnrollPoW when set, else the DM/PoWDifficulty fallback (mirrors
	// Membership.enrollDifficulty). Effective DM PoW is PoWDifficulty (0 disables DMs).
	enrollPoW := cfg.EnrollPoW
	if enrollPoW <= 0 {
		enrollPoW = cfg.PoWDifficulty
	}

	// Effective allowed kinds: the configured set when present, else the shipped default (mirrors
	// config.Load, which substitutes DefaultAllowedKinds when the file leaves allowed_kinds empty).
	allowed := cfg.AllowedKinds
	if len(allowed) == 0 {
		allowed = config.DefaultAllowedKinds
	}

	return map[string]any{
		"schema_version": config.SchemaVersion,
		"enforced": map[string]any{
			"blind_required":          cfg.BlindRequired,
			"bytes_per_token":         cfg.BytesPerToken,
			"private_group_read_auth": cfg.PrivateGroupReadAuth,
		},
		"pow": map[string]any{
			"enroll": enrollPoW,
			"dm":     cfg.PoWDifficulty,
		},
		// Token domain separation is active (posting tokens verified against a DISTINCT key) once the
		// operator supplies posting_issuer_public_keys. See config.PostingIssuerPublicKeys.
		"token_domain_sep": len(cfg.PostingIssuerPublicKeys) > 0,
		"issuer_key_fingerprints": map[string]any{
			// enroll = the general issuer keys (enrollment/draw credentials and the fallback for
			// posting/binding when those dedicated lists are empty). posting/binding come from their
			// own config lists and are empty until the domain-sep keys are supplied.
			"enroll":  keyFingerprints(cfg.IssuerPublicKeys),
			"posting": keyFingerprints(cfg.PostingIssuerPublicKeys),
			"binding": keyFingerprints(cfg.BindingIssuerPublicKeys),
		},
		"allowed_kinds":        allowed,
		"reject_codes_version": policy.RejectCodesVersion,
	}
}

// keyFingerprints returns a "sha256:<hex>" fingerprint per PEM-encoded issuer key. The hash is over
// the DECODED DER (SPKI) bytes, NOT the PEM text — PEM whitespace/line-wrapping varies between
// exports of the same key, so hashing the text would produce unstable fingerprints. Any key that
// fails to PEM-decode is skipped (never panics); a nil/empty input yields an empty, non-nil slice
// so it marshals to [] rather than null. Reuses the same pem.Decode approach as
// config.ParseIssuerKeys.
func keyFingerprints(pems []string) []string {
	out := make([]string, 0, len(pems))
	for _, p := range pems {
		block, _ := pem.Decode([]byte(p))
		if block == nil {
			continue // skip un-decodable keys rather than panicking
		}
		sum := sha256.Sum256(block.Bytes)
		out = append(out, "sha256:"+hex.EncodeToString(sum[:]))
	}
	return out
}
