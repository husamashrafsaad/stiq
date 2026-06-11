/**
 * Blind-RSA client (RFC 9474, PLAN.md §3.3). This is the member's half of the blind
 * signature: blind a token before showing it to the organizer, then unblind the result.
 *
 * Production wires `@cloudflare/blindrsa-ts` (RFC 9474, SHA384 PSS Deterministic — matching
 * the relay's circl verifier) behind this interface. That lib uses WebCrypto, which on RN
 * needs a SubtleCrypto polyfill; it is therefore a native/integration seam, validated
 * on-device against the Go relay (whose verification is already real-tested). Tests here
 * inject MockBlindRsa to exercise the enrollment orchestration and payload formats.
 */
export interface BlindResult {
  /** The prepared message that the issuer's signature will cover (verified by the relay). */
  prepared: Uint8Array;
  /** The blinded message shown to the issuer (it learns nothing about the token). */
  blinded: Uint8Array;
  /** Opaque state needed to finalize. */
  state: unknown;
}

export interface BlindRsaClient {
  blind(issuerPublicKey: string, token: Uint8Array): Promise<BlindResult>;
  /** Unblind the issuer's blind signature into a normal signature over `prepared`. */
  finalize(state: unknown, blindSignature: Uint8Array): Promise<Uint8Array>;
}

/**
 * Deterministic test double. NOT cryptographic — it only lets the enrollment flow and
 * payload formats be tested without WebCrypto. Never use in production.
 */
export class MockBlindRsa implements BlindRsaClient {
  async blind(_issuerPublicKey: string, token: Uint8Array): Promise<BlindResult> {
    // Deterministic "blinding": prepared = token (deterministic variant); blinded marks it.
    const blinded = new Uint8Array(token.length + 1);
    blinded.set(token, 0);
    blinded[token.length] = 0xbb; // marker so a test can assert it differs from the token
    return {prepared: token, blinded, state: {token}};
  }

  async finalize(_state: unknown, blindSignature: Uint8Array): Promise<Uint8Array> {
    return blindSignature; // pass-through stand-in for the unblinded signature
  }
}
