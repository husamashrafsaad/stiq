/// <reference lib="dom" />
/**
 * Real blind-RSA client (RFC 9474) using @cloudflare/blindrsa-ts.
 *
 * Replaces MockBlindRsa in production. Requires global.crypto.subtle — provided on Hermes by the
 * pure-JS shim installed in polyfills.js (onboarding/webcryptoShim.ts), and natively under Jest.
 *
 * Algorithm: RSABSSA-SHA384-PSS-Deterministic (matches the Go relay verifier
 * which uses cloudflare/circl with the same suite).
 *
 * The private key stays on the organizer's machine (issuer/issuer.js). This
 * file only ever touches the issuer's PUBLIC key.
 */
import {RSABSSA} from '@cloudflare/blindrsa-ts';
import {base64ToBytes} from '../util/base64';
import type {BlindRsaClient, BlindResult} from './blindrsa';

interface BlindState {
  inv: Uint8Array;
  publicKey: CryptoKey;
  preparedMsg: Uint8Array;
}

export class RealBlindRsa implements BlindRsaClient {
  private readonly suite = RSABSSA.SHA384.PSS.Deterministic();

  async blind(issuerPublicKeyB64: string, token: Uint8Array): Promise<BlindResult> {
    const keyDer = base64ToBytes(issuerPublicKeyB64);

    // Key must be extractable=true — the library exports it to JWK internally
    // to access the raw modulus for the blinding math.
    const publicKey = await crypto.subtle.importKey(
      'spki',
      // WebCrypto accepts a Uint8Array at runtime; cast satisfies the lib's ArrayBuffer generic.
      keyDer as unknown as ArrayBuffer,
      {name: 'RSA-PSS', hash: 'SHA-384'},
      true,
      ['verify'],
    );

    // In Deterministic mode, prepare() is a no-op (prefix length = 0),
    // so preparedMsg === token. We call it anyway to stay spec-compliant.
    const preparedMsg = this.suite.prepare(token);

    const {blindedMsg, inv} = await this.suite.blind(publicKey, preparedMsg);

    const state: BlindState = {inv, publicKey, preparedMsg};
    return {prepared: preparedMsg, blinded: blindedMsg, state};
  }

  async finalize(state: unknown, blindSignature: Uint8Array): Promise<Uint8Array> {
    const {inv, publicKey, preparedMsg} = state as BlindState;
    return this.suite.finalize(publicKey, preparedMsg, blindSignature, inv);
  }
}
