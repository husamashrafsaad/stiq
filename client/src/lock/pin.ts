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
import {sha256} from '@noble/hashes/sha2.js';
import type {SecureStorage} from '../keys/keystore';
import {bytesToHex, hexToBytes} from '../util/hex';
import {randomBytes} from '../util/random';

export type PinVerifyResult = 'standard' | 'duress' | 'invalid';

export type HashFn = (data: Uint8Array) => Promise<Uint8Array>;

const STANDARD_ITEM = 'stiq.pin.standard';
const DURESS_ITEM = 'stiq.pin.duress';
const SALT_BYTES = 16;

/** Default PIN hash: SHA-256 via @noble/hashes (pure JS, works in Hermes). */
export const webcryptoSha256: HashFn = async data => sha256(data);

export class PinVault {
  constructor(
    private readonly storage: SecureStorage,
    private readonly hash: HashFn = webcryptoSha256,
  ) {}

  /**
   * Register the standard (unlock) PIN, and OPTIONALLY a distinct duress PIN.
   *
   * Onboarding sets only the unlock PIN — the duress (panic-wipe) PIN is opt-in and configured
   * later from Settings. When a duress PIN is supplied it must differ from the standard one;
   * when it is omitted, any previously-stored duress slot is cleared so no stale value lingers.
   */
  async setPins(standardPin: string, duressPin?: string): Promise<void> {
    await this.storage.setItem(STANDARD_ITEM, await this.seal(standardPin));
    if (duressPin) {
      if (standardPin === duressPin) {
        throw new Error('standard and duress PINs must differ');
      }
      await this.storage.setItem(DURESS_ITEM, await this.seal(duressPin));
    } else {
      await this.storage.removeItem(DURESS_ITEM);
    }
  }

  /** True once an unlock PIN exists. The duress slot is optional and not required here. */
  async isConfigured(): Promise<boolean> {
    return (await this.storage.getItem(STANDARD_ITEM)) !== null;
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
