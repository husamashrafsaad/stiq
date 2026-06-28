/**
 * Paper-key backup encoding (Settings → Key backup).
 *
 * A Nostr secret key is 32 raw bytes (64 hex chars). To let a user write it down by hand and
 * type it back later, we encode those exact 32 bytes as a BIP-39 mnemonic. We deliberately use
 * the *reversible* entropy<->mnemonic mapping (entropyToMnemonic / mnemonicToEntropy), NOT the
 * NIP-06 seed-derivation path: NIP-06 runs the words through a one-way KDF + BIP-32 derivation,
 * so it could never reproduce a key that was generated randomly. entropyToMnemonic round-trips
 * the raw key losslessly, so the phrase IS the key.
 *
 * 32 bytes of entropy → 24 words (256 bits + 8-bit checksum = 24 × 11). The built-in checksum
 * means a single mistyped/transposed word is caught on restore instead of silently yielding a
 * different identity.
 *
 * SECURITY: nothing here logs, persists, or transmits the key/phrase. Callers must treat the
 * return values as secret and avoid console logging them.
 */
import {entropyToMnemonic, mnemonicToEntropy, validateMnemonic} from '@scure/bip39';
import {wordlist} from '@scure/bip39/wordlists/english.js';
import {bytesToHex, hexToBytes} from '../util/hex';

/** Number of words a 32-byte (256-bit) key encodes to. */
export const BACKUP_WORD_COUNT = 24;

/**
 * Encode a 32-byte hex private key as a 24-word BIP-39 mnemonic (reversible).
 * @throws if `hex` is not exactly 64 hex chars (32 bytes).
 */
export function privkeyToMnemonic(hex: string): string {
  const clean = hex.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(clean)) {
    throw new Error('private key must be 64 hex characters (32 bytes)');
  }
  const bytes = hexToBytes(clean);
  try {
    return entropyToMnemonic(bytes, wordlist);
  } finally {
    bytes.fill(0); // scrub the transient copy
  }
}

/**
 * Decode a 24-word BIP-39 mnemonic back to the 32-byte hex private key.
 * Validates the words and the BIP-39 checksum first.
 * @throws if the phrase is not a valid mnemonic over the English wordlist.
 */
export function mnemonicToPrivkey(mnemonic: string): string {
  const normalized = normalizeMnemonic(mnemonic);
  if (!validateMnemonic(normalized, wordlist)) {
    throw new Error('invalid backup phrase (unknown word or bad checksum)');
  }
  const bytes = mnemonicToEntropy(normalized, wordlist);
  try {
    return bytesToHex(bytes);
  } finally {
    bytes.fill(0); // scrub the transient copy
  }
}

/** Whether a phrase is a valid BIP-39 mnemonic (does not check word count). */
export function isValidMnemonic(mnemonic: string): boolean {
  return validateMnemonic(normalizeMnemonic(mnemonic), wordlist);
}

/** Lowercase, trim, and collapse interior whitespace to single spaces. */
function normalizeMnemonic(mnemonic: string): string {
  return mnemonic.trim().toLowerCase().replace(/\s+/g, ' ');
}
