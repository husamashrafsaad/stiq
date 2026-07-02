/**
 * communityKey — the one shared 32-byte key that makes a post relay-blind but member-readable.
 *
 * Every blind post's author identity is encrypted (via ./attribution) under a single symmetric
 * key held by all members of a community. Members decrypt it to attribute posts (profiles,
 * threads, moderation); a relay/host, lacking the key, sees only ciphertext and cannot tell who
 * authored what. The key is the community's "membership secret" — it travels in the community /
 * join code the organizer hands out and is stored ONLY in hardware-backed SecureStorage.
 *
 * This mirrors channels/groupCrypto's shared-space-key model (a random 32-byte value used
 * directly as a NIP-44 conversation key) but scoped to the whole community rather than one space.
 * PURE module: the SecureStorage is injected once at app init.
 */
import {generateSecretKey} from 'nostr-tools/pure';
import {bytesToHex, hexToBytes} from '../util/hex';
import {bytesToBase64, base64ToBytes} from '../util/base64';
import type {SecureStorage} from '../keys/keystore';

/** Community key width — the NIP-44 v2 conversation-key size. */
export const COMMUNITY_KEY_BYTES = 32;

const COMMUNITY_KEY_ITEM = 'stiq.community.key';

let _storage: SecureStorage | null = null;

/** Wire the secure storage backing the community key (app init). Idempotent. */
export function setCommunityKeyStorage(storage: SecureStorage | null): void {
  _storage = storage;
}

// In-memory active key so the hot feed/moderation path can resolve blind-post authors
// synchronously (mirrors the way space keys are cached in memory). Set once after loadCommunityKey
// resolves at app start, and updated on (re-)enrollment. null until loaded → posts resolve to
// their throwaway signer, exactly as a non-member/host sees them.
let _activeKey: Uint8Array | null = null;

/** Publish the loaded community key for synchronous readers. Pass null to clear (duress/logout). */
export function setActiveCommunityKey(key: Uint8Array | null): void {
  _activeKey = key;
}

/** The in-memory active community key, or null if none is loaded yet. */
export function getActiveCommunityKey(): Uint8Array | null {
  return _activeKey;
}

/** Mint a fresh community key (organizer, once per community). */
export function mintCommunityKey(): Uint8Array {
  return generateSecretKey();
}

/** Encode a community key for transport inside a community / join code (base64). */
export function encodeCommunityKey(key: Uint8Array): string {
  return bytesToBase64(key);
}

/** Decode a community key from a community / join code. Returns null if malformed. */
export function decodeCommunityKey(b64: string): Uint8Array | null {
  try {
    const key = base64ToBytes(b64);
    return key.length === COMMUNITY_KEY_BYTES ? key : null;
  } catch {
    return null;
  }
}

/** Persist the community key received at enrollment. No-op if storage is unwired. */
export async function storeCommunityKey(key: Uint8Array): Promise<void> {
  if (!_storage) return;
  if (key.length !== COMMUNITY_KEY_BYTES) {
    throw new Error('refusing to store a malformed community key');
  }
  await _storage.setItem(COMMUNITY_KEY_ITEM, bytesToHex(key));
}

/** Load the community key, or null when absent / no storage / corrupt. */
export async function loadCommunityKey(): Promise<Uint8Array | null> {
  if (!_storage) return null;
  try {
    const hex = await _storage.getItem(COMMUNITY_KEY_ITEM);
    if (!hex) return null;
    const key = hexToBytes(hex);
    return key.length === COMMUNITY_KEY_BYTES ? key : null;
  } catch {
    return null;
  }
}

/** Wipe the community key (duress reset / re-enroll). */
export async function clearCommunityKey(): Promise<void> {
  if (!_storage) return;
  await _storage.removeItem(COMMUNITY_KEY_ITEM);
}
