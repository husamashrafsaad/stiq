/**
 * Dual-PIN vault (PLAN.md §3.5 / Step 10).
 *
 * Two PIN slots are registered: a standard PIN and a duress PIN. `verify` classifies an
 * entered PIN as 'standard', 'duress', or 'invalid' — it performs NO destructive action.
 * Step 11 wires the duress classification to the wipe. PINs are stored salted-and-hashed in
 * the hardware-backed SecureStorage (defense in depth on top of at-rest encryption).
 *
 * NOTE: PINs are low-entropy. Production should use a slow KDF (PBKDF2/scrypt/argon2) and
 * rate-limit attempts; the injectable `HashFn` is the seam for that. The default uses a
 * single SHA-256 via WebCrypto.
 */
import type {SecureStorage} from '../keys/keystore';
import {bytesToHex, hexToBytes} from '../util/hex';
import {randomBytes} from '../util/random';

export type PinVerifyResult = 'standard' | 'duress' | 'invalid';

export type HashFn = (data: Uint8Array) => Promise<Uint8Array>;

const STANDARD_ITEM = 'stiq.pin.standard';
const DURESS_ITEM = 'stiq.pin.duress';
const SALT_BYTES = 16;

interface WebCryptoSubtleLike {
  subtle: {digest(algorithm: string, data: Uint8Array): Promise<ArrayBuffer>};
}

/** Default PIN hash: SHA-256 via WebCrypto (Node + RN-with-polyfill). */
export const webcryptoSha256: HashFn = async data => {
  const webcrypto = (globalThis as unknown as {crypto: WebCryptoSubtleLike}).crypto;
  const digest = await webcrypto.subtle.digest('SHA-256', data);
  return new Uint8Array(digest);
};

export class PinVault {
  constructor(
    private readonly storage: SecureStorage,
    private readonly hash: HashFn = webcryptoSha256,
  ) {}

  /** Register both PINs. They must differ. */
  async setPins(standardPin: string, duressPin: string): Promise<void> {
    if (standardPin === duressPin) {
      throw new Error('standard and duress PINs must differ');
    }
    await this.storage.setItem(STANDARD_ITEM, await this.seal(standardPin));
    await this.storage.setItem(DURESS_ITEM, await this.seal(duressPin));
  }

  async isConfigured(): Promise<boolean> {
    return (
      (await this.storage.getItem(STANDARD_ITEM)) !== null &&
      (await this.storage.getItem(DURESS_ITEM)) !== null
    );
  }

  /** Classify an entered PIN. No side effects. */
  async verify(pin: string): Promise<PinVerifyResult> {
    if (await this.matches(STANDARD_ITEM, pin)) {
      return 'standard';
    }
    if (await this.matches(DURESS_ITEM, pin)) {
      return 'duress';
    }
    return 'invalid';
  }

  async clear(): Promise<void> {
    await this.storage.removeItem(STANDARD_ITEM);
    await this.storage.removeItem(DURESS_ITEM);
  }

  private async seal(pin: string): Promise<string> {
    const salt = randomBytes(SALT_BYTES);
    const digest = await this.hash(concat(salt, utf8(pin)));
    return `${bytesToHex(salt)}:${bytesToHex(digest)}`;
  }

  private async matches(item: string, pin: string): Promise<boolean> {
    const stored = await this.storage.getItem(item);
    if (!stored) {
      return false;
    }
    const sep = stored.indexOf(':');
    if (sep === -1) {
      return false;
    }
    const salt = hexToBytes(stored.slice(0, sep));
    const expected = hexToBytes(stored.slice(sep + 1));
    const actual = await this.hash(concat(salt, utf8(pin)));
    return timingSafeEqual(actual, expected);
  }
}

interface TextEncoderLike {
  encode(input: string): Uint8Array;
}

function utf8(s: string): Uint8Array {
  const ctor = (globalThis as unknown as {TextEncoder: new () => TextEncoderLike}).TextEncoder;
  return new ctor().encode(s);
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

// eslint-disable-next-line no-bitwise -- constant-time comparison needs bit ops
function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i]! ^ b[i]!;
  }
  return diff === 0;
}
