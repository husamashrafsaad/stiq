package main

import (
	"bytes"
	"crypto/rand"
	"crypto/rsa"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/stiq/relay/internal/membership"
)

// signViaDashboard drives the organizer's /api/sign HTTP handler exactly as the app does:
// it builds the invite-embedded request code (stiq:cred-req:1;<INVITE>;<blindedB64>) the
// client produces in enrollment.ts begin(), and returns the unblinded blind-signature.
func signViaDashboard(t *testing.T, invite string, blindedMsg []byte) (*httptest.ResponseRecorder, []byte) {
	t.Helper()
	reqCode := reqPrefix + invite + ";" + base64.StdEncoding.EncodeToString(blindedMsg)
	body, _ := json.Marshal(map[string]string{"request_code": reqCode})
	rec := httptest.NewRecorder()
	handleSign(rec, httptest.NewRequest(http.MethodPost, "/api/sign", bytes.NewReader(body)))
	if rec.Code != http.StatusOK {
		return rec, nil
	}
	var resp struct {
		ResponseCode string `json:"response_code"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if !strings.HasPrefix(resp.ResponseCode, respPrefix) {
		t.Fatalf("response code missing prefix: %q", resp.ResponseCode)
	}
	blindedSig, err := base64.StdEncoding.DecodeString(resp.ResponseCode[len(respPrefix):])
	if err != nil {
		t.Fatalf("response code base64: %v", err)
	}
	return rec, blindedSig
}

// TestSignAcceptsInviteEmbeddedRequest is the regression test for the onboarding mismatch
// that made posts fail with "blocked: not a member": the client embeds the invite code in
// the request, and the dashboard must parse+spend it, then blind-sign the token so the
// resulting credential verifies against the issuer public key.
func TestSignAcceptsInviteEmbeddedRequest(t *testing.T) {
	sk, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	issuer = membership.NewIssuer(sk)
	pub := &sk.PublicKey

	invites = []InviteEntry{{Code: "STIQ-ABCD-2345"}}

	token := bytes.Repeat([]byte{0x7}, 32)
	cred, err := membership.RequestCredential(pub, token, func(blindedMsg []byte) ([]byte, error) {
		_, blindedSig := signViaDashboard(t, "STIQ-ABCD-2345", blindedMsg)
		return blindedSig, nil
	})
	if err != nil {
		t.Fatalf("end-to-end credential request failed: %v", err)
	}
	if !membership.Verify(pub, cred) {
		t.Fatal("credential from dashboard-signed request does not verify against issuer key")
	}

	// The invite must now be spent.
	if !invites[0].Used {
		t.Fatal("invite code was not marked used after signing")
	}
	// A second attempt with the same invite must be refused (no double-issuance).
	rec, _ := signViaDashboard(t, "STIQ-ABCD-2345", []byte("ignored"))
	if rec.Code == http.StatusOK {
		t.Fatal("reused invite code must be rejected")
	}
}

// TestSignRejectsUnknownInvite ensures a request bearing an invite the organizer never
// issued is refused outright.
func TestSignRejectsUnknownInvite(t *testing.T) {
	sk, _ := rsa.GenerateKey(rand.Reader, 2048)
	issuer = membership.NewIssuer(sk)
	invites = nil

	rec, _ := signViaDashboard(t, "STIQ-ZZZZ-9999", bytes.Repeat([]byte{1}, 256))
	if rec.Code == http.StatusOK {
		t.Fatal("unknown invite code must be rejected")
	}
}
