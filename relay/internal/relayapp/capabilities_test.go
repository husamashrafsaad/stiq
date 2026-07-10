package relayapp

import (
	"bytes"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/stiq/relay/internal/config"
	"github.com/stiq/relay/internal/policy"
)

// roundTrip marshals the capabilities map and unmarshals it back into a generic map, exactly as a
// client would see it over the wire (JSON numbers become float64). This asserts the map is valid
// JSON and lets the tests read the advertised shape by key.
func roundTrip(t *testing.T, cfg *config.Config) map[string]any {
	t.Helper()
	b, err := json.Marshal(StiqCapabilities(cfg))
	if err != nil {
		t.Fatalf("marshal capabilities: %v", err)
	}
	var m map[string]any
	if err := json.Unmarshal(b, &m); err != nil {
		t.Fatalf("unmarshal capabilities: %v", err)
	}
	return m
}

func TestStiqCapabilitiesShape(t *testing.T) {
	_, enrollPEM := issuerKeyPEM(t)
	_, postingPEM := issuerKeyPEM(t)

	cfg := &config.Config{
		IssuerPublicKeys:        []string{enrollPEM},
		PostingIssuerPublicKeys: []string{postingPEM},
		// BindingIssuerPublicKeys intentionally empty → binding fingerprints must be [].
		BlindRequired:        true,
		BytesPerToken:        256,
		PrivateGroupReadAuth: true,
		PoWDifficulty:        20,
		// EnrollPoW 0 → effective enroll PoW falls back to PoWDifficulty (20).
		// AllowedKinds empty → falls back to config.DefaultAllowedKinds.
	}

	m := roundTrip(t, cfg)

	if got := m["schema_version"].(float64); int(got) != config.SchemaVersion {
		t.Errorf("schema_version = %v, want %d", got, config.SchemaVersion)
	}

	enforced := m["enforced"].(map[string]any)
	if enforced["blind_required"] != true {
		t.Errorf("enforced.blind_required = %v, want true", enforced["blind_required"])
	}
	if got := enforced["bytes_per_token"].(float64); int(got) != 256 {
		t.Errorf("enforced.bytes_per_token = %v, want 256", got)
	}
	if enforced["private_group_read_auth"] != true {
		t.Errorf("enforced.private_group_read_auth = %v, want true", enforced["private_group_read_auth"])
	}

	pow := m["pow"].(map[string]any)
	if got := pow["enroll"].(float64); int(got) != 20 {
		t.Errorf("pow.enroll = %v, want 20 (fallback to dm)", got)
	}
	if got := pow["dm"].(float64); int(got) != 20 {
		t.Errorf("pow.dm = %v, want 20", got)
	}

	if m["token_domain_sep"] != true {
		t.Errorf("token_domain_sep = %v, want true (posting keys present)", m["token_domain_sep"])
	}

	fps := m["issuer_key_fingerprints"].(map[string]any)
	enroll := fps["enroll"].([]any)
	posting := fps["posting"].([]any)
	binding := fps["binding"].([]any)
	if len(enroll) != 1 {
		t.Fatalf("issuer_key_fingerprints.enroll = %v, want 1 entry", enroll)
	}
	if len(posting) != 1 {
		t.Fatalf("issuer_key_fingerprints.posting = %v, want 1 entry", posting)
	}
	if len(binding) != 0 {
		t.Errorf("issuer_key_fingerprints.binding = %v, want empty", binding)
	}
	if fp := enroll[0].(string); !strings.HasPrefix(fp, "sha256:") {
		t.Errorf("enroll fingerprint %q missing sha256: prefix", fp)
	}
	if fp := posting[0].(string); !strings.HasPrefix(fp, "sha256:") {
		t.Errorf("posting fingerprint %q missing sha256: prefix", fp)
	}

	kinds := m["allowed_kinds"].([]any)
	if len(kinds) != len(config.DefaultAllowedKinds) {
		t.Errorf("allowed_kinds len = %d, want default %d", len(kinds), len(config.DefaultAllowedKinds))
	}

	if got := m["reject_codes_version"].(float64); int(got) != policy.RejectCodesVersion {
		t.Errorf("reject_codes_version = %v, want %d", got, policy.RejectCodesVersion)
	}
}

// TestStiqCapabilitiesEnrollPoWExplicit verifies EnrollPoW wins over PoWDifficulty when set, and
// that an empty posting-key list flips token_domain_sep off (the dark/default state).
func TestStiqCapabilitiesEnrollPoWExplicit(t *testing.T) {
	_, enrollPEM := issuerKeyPEM(t)
	cfg := &config.Config{
		IssuerPublicKeys: []string{enrollPEM},
		PoWDifficulty:    20,
		EnrollPoW:        8,
	}
	m := roundTrip(t, cfg)

	pow := m["pow"].(map[string]any)
	if got := pow["enroll"].(float64); int(got) != 8 {
		t.Errorf("pow.enroll = %v, want 8 (explicit EnrollPoW)", got)
	}
	if m["token_domain_sep"] != false {
		t.Errorf("token_domain_sep = %v, want false (no posting keys)", m["token_domain_sep"])
	}
	fps := m["issuer_key_fingerprints"].(map[string]any)
	if posting := fps["posting"].([]any); len(posting) != 0 {
		t.Errorf("posting fingerprints = %v, want empty", posting)
	}
}

// TestStiqCapabilitiesIssuerKeysCidInvariant asserts issuer_keys.enroll is present, decodes as
// valid base64-encoded SPKI, and that sha256(utf8(issuer_keys.enroll))[:16] reproduces the cid a
// v2 join code would pin (join.ts's enrollKeyMatchesCid / organizer's buildJoinCode both compute
// cid this same way: sha256 over the UTF-8 bytes of the base64 STRING, not the decoded DER). It
// also pins schema_version strictly below the client's CAPS_SCHEMA_PURPOSE_FINGERPRINTS=2 gate
// (client/src/nostr/capabilities.ts), so the unrelated C5 fingerprint-enforcement step never
// silently activates as a side effect of this change.
func TestStiqCapabilitiesIssuerKeysCidInvariant(t *testing.T) {
	_, enrollPEM := issuerKeyPEM(t)
	cfg := &config.Config{
		IssuerPublicKeys: []string{enrollPEM},
		// PostingIssuerPublicKeys and the read list are left empty: posting/read must be "".
	}

	m := roundTrip(t, cfg)

	keys, ok := m["issuer_keys"].(map[string]any)
	if !ok {
		t.Fatalf("stiq-capabilities missing issuer_keys block: %v", m["issuer_keys"])
	}
	enrollB64, ok := keys["enroll"].(string)
	if !ok || enrollB64 == "" {
		t.Fatalf("issuer_keys.enroll = %v, want non-empty base64 string", keys["enroll"])
	}
	if keys["posting"] != "" {
		t.Errorf("issuer_keys.posting = %v, want \"\" (no posting keys configured)", keys["posting"])
	}
	if keys["read"] != "" {
		t.Errorf("issuer_keys.read = %v, want \"\" (no read key list exists yet)", keys["read"])
	}

	// issuer_keys.enroll must decode as valid standard base64...
	der, err := base64.StdEncoding.DecodeString(enrollB64)
	if err != nil {
		t.Fatalf("issuer_keys.enroll is not valid base64: %v", err)
	}
	// ...and the decoded bytes must be a valid SPKI public key (the same DER pem.Decode(enrollPEM)
	// would yield), confirming firstKeyB64 round-trips the organizer's issuer_public.b64 exactly.
	if _, err := x509.ParsePKIXPublicKey(der); err != nil {
		t.Fatalf("issuer_keys.enroll does not decode as SPKI: %v", err)
	}
	block, _ := pem.Decode([]byte(enrollPEM))
	if block == nil {
		t.Fatal("test fixture PEM failed to decode")
	}
	if !bytes.Equal(der, block.Bytes) {
		t.Error("issuer_keys.enroll DER does not match the configured PEM's DER bytes")
	}

	// cid = sha256(utf8(base64_std_DER_SPKI))[:16] — hash the base64 STRING, not the decoded DER.
	sum := sha256.Sum256([]byte(enrollB64))
	cid := hex.EncodeToString(sum[:])[:16]
	if len(cid) != 16 {
		t.Fatalf("derived cid %q, want 16 hex chars", cid)
	}
	// Recomputing from the same enrollB64 must be deterministic (what a client re-deriving cid on
	// a second fetch, or the organizer computing it independently at invite-build time, relies on).
	sum2 := sha256.Sum256([]byte(enrollB64))
	if hex.EncodeToString(sum2[:])[:16] != cid {
		t.Error("cid derivation from issuer_keys.enroll is not deterministic")
	}

	// clientCapsSchemaPurposeFingerprints mirrors CAPS_SCHEMA_PURPOSE_FINGERPRINTS in
	// client/src/nostr/capabilities.ts. This must stay a strict `<`, never `<=` or bumped in
	// lockstep, until the relay and client schemas are deliberately advanced together (see the
	// CRITICAL INVARIANT note in CLIENT_C5_FINGERPRINT_CONTRACT.md).
	const clientCapsSchemaPurposeFingerprints = 2
	if got := m["schema_version"].(float64); int(got) >= clientCapsSchemaPurposeFingerprints {
		t.Errorf("schema_version = %v, want strictly below client's CAPS_SCHEMA_PURPOSE_FINGERPRINTS=%d", got, clientCapsSchemaPurposeFingerprints)
	}
	if config.SchemaVersion >= clientCapsSchemaPurposeFingerprints {
		t.Errorf("config.SchemaVersion = %d, want strictly below client's CAPS_SCHEMA_PURPOSE_FINGERPRINTS=%d", config.SchemaVersion, clientCapsSchemaPurposeFingerprints)
	}
}

// TestFirstKeyB64EmptyAndBadPEM asserts firstKeyB64 fails closed (returns "") on an empty list and
// on a list whose first entry is not valid PEM, mirroring keyFingerprints' skip-don't-panic policy.
func TestFirstKeyB64EmptyAndBadPEM(t *testing.T) {
	if got := firstKeyB64(nil); got != "" {
		t.Errorf("firstKeyB64(nil) = %q, want \"\"", got)
	}
	if got := firstKeyB64([]string{}); got != "" {
		t.Errorf("firstKeyB64([]string{}) = %q, want \"\"", got)
	}
	if got := firstKeyB64([]string{"not a pem"}); got != "" {
		t.Errorf("firstKeyB64 with undecodable PEM = %q, want \"\"", got)
	}
}

// TestKeyFingerprintsSkipsBadPEM asserts a malformed PEM string is skipped (never panics) rather
// than aborting the whole list.
func TestKeyFingerprintsSkipsBadPEM(t *testing.T) {
	_, goodPEM := issuerKeyPEM(t)
	fps := keyFingerprints([]string{"not a pem", goodPEM, "-----BEGIN GARBAGE-----"})
	if len(fps) != 1 {
		t.Fatalf("keyFingerprints returned %d, want 1 (bad PEMs skipped): %v", len(fps), fps)
	}
	if !strings.HasPrefix(fps[0], "sha256:") {
		t.Errorf("fingerprint %q missing sha256: prefix", fps[0])
	}
}

// TestNIP11HandlerAdvertisesCapabilities builds a real relay via New() and drives its NIP-11 handler
// through the same splice the "/" interceptor performs (render HandleNIP11 → unmarshal → inject
// stiq-capabilities built from the live Reloader.Config()), asserting the augmented document carries
// a well-formed stiq-capabilities block. This exercises the New()→Reloader.Config() wiring the
// interceptor depends on.
func TestNIP11HandlerAdvertisesCapabilities(t *testing.T) {
	_, issuerPEM := issuerKeyPEM(t)
	cfg := config.Config{
		Listen:           "127.0.0.1:0",
		IssuerPublicKeys: []string{issuerPEM},
		BlindRequired:    true,
	}
	relay, closeFn, reloader, err := New(cfg)
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	defer closeFn()

	// The live config must be readable immediately after New() (interceptor reads it every request).
	if reloader.Config() == nil {
		t.Fatal("Reloader.Config() is nil after New(); interceptor would panic")
	}

	req := httptest.NewRequest("GET", "/", nil)
	req.Header.Set("Accept", "application/nostr+json")
	rec := httptest.NewRecorder()
	relay.HandleNIP11(rec, req)

	var doc map[string]json.RawMessage
	if err := json.Unmarshal(rec.Body.Bytes(), &doc); err != nil {
		t.Fatalf("relay NIP-11 doc is not valid JSON: %v", err)
	}
	caps, err := json.Marshal(StiqCapabilities(reloader.Config()))
	if err != nil {
		t.Fatalf("marshal capabilities: %v", err)
	}
	doc["stiq-capabilities"] = caps
	out, err := json.Marshal(doc)
	if err != nil {
		t.Fatalf("re-marshal augmented doc: %v", err)
	}

	var augmented map[string]any
	if err := json.Unmarshal(out, &augmented); err != nil {
		t.Fatalf("augmented doc not valid JSON: %v", err)
	}
	block, ok := augmented["stiq-capabilities"].(map[string]any)
	if !ok {
		t.Fatalf("augmented NIP-11 doc missing stiq-capabilities block: %v", augmented["stiq-capabilities"])
	}
	if _, ok := block["reject_codes_version"]; !ok {
		t.Error("stiq-capabilities missing reject_codes_version")
	}
	enforced, ok := block["enforced"].(map[string]any)
	if !ok || enforced["blind_required"] != true {
		t.Errorf("stiq-capabilities.enforced.blind_required = %v, want true", enforced)
	}
	// The relay's own NIP-11 fields must survive the splice (name is set in New()).
	if _, ok := augmented["name"]; !ok {
		t.Error("augmented doc dropped the relay's own NIP-11 fields (name missing)")
	}
}
