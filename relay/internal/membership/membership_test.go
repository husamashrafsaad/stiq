package membership

import (
	"crypto/rand"
	"crypto/rsa"
	"os"
	"testing"
	"time"
)

func issuerKey(t *testing.T) *rsa.PrivateKey {
	t.Helper()
	sk, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("gen issuer key: %v", err)
	}
	return sk
}

func randomToken(t *testing.T) []byte {
	t.Helper()
	tok := make([]byte, 32)
	if _, err := rand.Read(tok); err != nil {
		t.Fatalf("rand token: %v", err)
	}
	return tok
}

// Full RFC 9474 blind round trip: the issuer signs a blinded token without seeing it, and
// the resulting credential verifies under the issuer public key.
func TestBlindCredentialEndToEnd(t *testing.T) {
	sk := issuerKey(t)
	issuer := NewIssuer(sk)
	token := randomToken(t)

	var sawBlinded []byte
	cred, err := RequestCredential(&sk.PublicKey, token, func(blinded []byte) ([]byte, error) {
		sawBlinded = append([]byte(nil), blinded...) // what the issuer actually sees
		return issuer.BlindSign(blinded)
	})
	if err != nil {
		t.Fatalf("RequestCredential: %v", err)
	}

	if !Verify(&sk.PublicKey, cred) {
		t.Fatal("expected a valid credential")
	}
	// Unlinkability sanity: the issuer never saw the raw token.
	if string(sawBlinded) == string(token) {
		t.Fatal("issuer saw the unblinded token — blinding failed")
	}
}

func TestVerifyRejectsWrongIssuer(t *testing.T) {
	sk := issuerKey(t)
	other := issuerKey(t)
	issuer := NewIssuer(sk)
	cred, err := RequestCredential(&sk.PublicKey, randomToken(t), issuer.BlindSign)
	if err != nil {
		t.Fatalf("RequestCredential: %v", err)
	}
	if Verify(&other.PublicKey, cred) {
		t.Fatal("credential verified under the wrong issuer key")
	}
	if !VerifyAny([]*rsa.PublicKey{&other.PublicKey, &sk.PublicKey}, cred) {
		t.Fatal("VerifyAny should accept when one key matches")
	}
}

func TestStoreBindIsOneShot(t *testing.T) {
	s := NewMemStore()
	id := TokenID(randomToken(t))

	if s.IsSpent(id) || s.IsBound("npubA") {
		t.Fatal("fresh store should be empty")
	}
	if err := s.Bind(id, "npubA"); err != nil {
		t.Fatalf("bind: %v", err)
	}
	if !s.IsSpent(id) {
		t.Fatal("token should be spent after bind")
	}
	if !s.IsBound("npubA") {
		t.Fatal("npubA should be bound")
	}
	if s.IsBound("npubB") {
		t.Fatal("npubB was never bound")
	}
}

func TestStorePersistsAcrossReload(t *testing.T) {
	path := t.TempDir() + "/membership.json"
	s1, err := LoadMemStore(path)
	if err != nil {
		t.Fatalf("load: %v", err)
	}
	id := TokenID(randomToken(t))
	if err := s1.Bind(id, "npubA"); err != nil {
		t.Fatalf("bind: %v", err)
	}

	s2, err := LoadMemStore(path)
	if err != nil {
		t.Fatalf("reload: %v", err)
	}
	if !s2.IsBound("npubA") || !s2.IsSpent(id) {
		t.Fatal("membership state did not persist across reload")
	}
}

func TestBoundAtStampedAndPersists(t *testing.T) {
	path := t.TempDir() + "/membership.json"
	s1, err := LoadMemStore(path)
	if err != nil {
		t.Fatalf("load: %v", err)
	}
	// Pin the clock so the asserted bind time is deterministic.
	fixed := time.Unix(1_700_000_000, 0)
	s1.now = func() time.Time { return fixed }

	if _, ok := s1.BoundAt("npubA"); ok {
		t.Fatal("unbound pubkey must have no bind time")
	}
	if err := s1.Bind(TokenID(randomToken(t)), "npubA"); err != nil {
		t.Fatalf("bind: %v", err)
	}
	ts, ok := s1.BoundAt("npubA")
	if !ok || ts != fixed.Unix() {
		t.Fatalf("expected bind time %d, got %d (ok=%v)", fixed.Unix(), ts, ok)
	}

	// Survives a JSON round-trip.
	s2, err := LoadMemStore(path)
	if err != nil {
		t.Fatalf("reload: %v", err)
	}
	if ts2, ok := s2.BoundAt("npubA"); !ok || ts2 != fixed.Unix() {
		t.Fatalf("bind time did not persist: got %d (ok=%v)", ts2, ok)
	}
}

// TestBoundWithoutTimestampTreatedAsOld covers the back-compat path: a member persisted before
// timestamping (present in the legacy `bound` slice, absent from `bound_at`) is still bound but
// reports no bind time — so newcomer rules treat them as an existing member.
func TestBoundWithoutTimestampTreatedAsOld(t *testing.T) {
	path := t.TempDir() + "/membership.json"
	// Hand-write a legacy file with no bound_at map.
	if err := os.WriteFile(path, []byte(`{"bound":["legacyNpub"],"spent":["tok1"]}`), 0o600); err != nil {
		t.Fatalf("write legacy file: %v", err)
	}
	s, err := LoadMemStore(path)
	if err != nil {
		t.Fatalf("load: %v", err)
	}
	if !s.IsBound("legacyNpub") {
		t.Fatal("legacy member should still be bound")
	}
	if _, ok := s.BoundAt("legacyNpub"); ok {
		t.Fatal("legacy member must report no bind time (treated as old)")
	}
}
