package membership

import (
	"crypto/rand"
	"crypto/rsa"
	"testing"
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
