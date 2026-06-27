/**
 * Real blind-RSA client — RFC 9474 SHA384PSSDeterministic (PLAN.md §3.3).
 *
 * Algorithm matches the Go relay's cloudflare/circl verifier exactly:
 *   Prepare  : identity (token → token, Deterministic variant)
 *   Blind    : EMSA-PSS-ENCODE the token (SHA-384, saltLen=48), then multiply by
 *              r^e mod n where r is a fresh random blinding factor.
 *   Finalize : multiply the organizer's blind signature by r_inv mod n to recover
 *              the normal RSA-PSS signature over the token.
 *
 * Dependencies: node-forge (direct dep, pure JS, works in Hermes since React Native
 * 0.71+ provides global.crypto.getRandomValues that node-forge uses for entropy).
 */
import forge from 'node-forge';
import type {BlindRsaClient, BlindResult} from './blindrsa';

// node-forge detects its global scope as `window` (undefined in Hermes/React Native).
// Manually seed its PRNG with WebCrypto entropy so PSS encode gets strong randomness.
function seedForge(): void {
  try {
    const seed = new Uint8Array(64);
    (globalThis as unknown as {crypto: Crypto}).crypto.getRandomValues(seed);
    // collectBytes exists on forge's PRNG at runtime but isn't in @types/node-forge.
    (forge.random as unknown as {collectBytes(s: string): void}).collectBytes(
      Array.from(seed, b => String.fromCharCode(b)).join(''),
    );
  } catch {
    // If seeding fails the PRNG falls back to date-based entropy — still usable.
  }
}

interface BlindState {
  r_inv: forge.jsbn.BigInteger;
  n: forge.jsbn.BigInteger;
}

export class RealBlindRsa implements BlindRsaClient {
  async blind(issuerPublicKeyB64: string, token: Uint8Array): Promise<BlindResult> {
    seedForge();
    // Parse base64-DER SPKI-encoded RSA public key.
    const der = forge.util.decode64(issuerPublicKeyB64);
    const pk = forge.pki.publicKeyFromAsn1(forge.asn1.fromDer(der));
    const n = pk.n;
    const e = pk.e;

    // EMSA-PSS-ENCODE(token, emBits = n.bitLength()-1, SHA-384, saltLen=48).
    const pss = forge.pss.create({
      md: forge.md.sha384.create(),
      mgf: forge.mgf.mgf1.create(forge.md.sha384.create()),
      saltLength: 48,
    });
    const msgMd = forge.md.sha384.create();
    msgMd.update(forge.util.binary.raw.encode(token));
    const emBits = n.bitLength() - 1;
    const em: string = pss.encode(msgMd, emBits);
    const m = new forge.jsbn.BigInteger(forge.util.bytesToHex(em), 16);

    // Generate a random blinding factor r in [2, n-1].
    // Use globalThis.crypto — bare `crypto` is not a global in Hermes/React Native.
    const wCrypto = (globalThis as unknown as {crypto: Crypto}).crypto;
    const kBytes = Math.ceil(n.bitLength() / 8);
    let r: forge.jsbn.BigInteger;
    do {
      const rRaw = new Uint8Array(kBytes);
      wCrypto.getRandomValues(rRaw);
      r = new forge.jsbn.BigInteger(u8ToHex(rRaw), 16).mod(n);
    } while (r.compareTo(forge.jsbn.BigInteger.ONE) <= 0);

    const r_inv = r.modInverse(n);

    // blinded = m * r^e mod n
    const blinded = m.multiply(r.modPow(e, n)).mod(n);

    return {
      prepared: token,
      blinded: biToBytes(blinded, kBytes),
      state: {r_inv, n} satisfies BlindState,
    };
  }

  async finalize(state: unknown, blindSignature: Uint8Array): Promise<Uint8Array> {
    const {r_inv, n} = state as BlindState;
    const kBytes = Math.ceil(n.bitLength() / 8);
    // sig = blindSig * r_inv mod n  (undoes the blinding factor)
    const sig = new forge.jsbn.BigInteger(u8ToHex(blindSignature), 16)
      .multiply(r_inv)
      .mod(n);
    return biToBytes(sig, kBytes);
  }
}

function u8ToHex(bytes: Uint8Array): string {
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

function biToBytes(bi: forge.jsbn.BigInteger, length: number): Uint8Array {
  const hex = bi.toString(16).padStart(length * 2, '0');
  return Uint8Array.from({length}, (_, i) =>
    parseInt(hex.slice(i * 2, i * 2 + 2), 16),
  );
}
