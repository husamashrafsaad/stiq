/**
 * blindPost — turn a content event into a relay-blind post.
 *
 * Given the unsigned content (note/comment/article/…), one spent token, and the author's real
 * key, this signs the event with a FRESH throwaway key and attaches the anti-spam token plus an
 * encrypted attribution tag. The relay sees a throwaway signer + a valid token; only community
 * members can decrypt who wrote it.
 *
 * PURE module. The caller supplies the real secret key (under the keystore guard) and the
 * community key, exactly as dm.ts is handed the sender key.
 */
import {finalizeEvent, generateSecretKey, getPublicKey, type Event} from 'nostr-tools/pure';
import type {UnsignedEvent} from '../keys/keystore';
import {bytesToBase64} from '../util/base64';
import {decryptForSpace} from '../channels/groupCrypto';
import {buildAttribution, parseAttribution, type Attribution, type AttributionMeta} from './attribution';
import {getContentEpochKey, hasContentEpochKey} from './contentKey';
import type {Token} from './wallet';
import {TAG_ATTR, TAG_SIG, TAG_TOKEN, TAG_ENC, ENC_NIP44, TAG_KE} from './protocol';

/**
 * Assemble a signed blind post from already-built parts: the caller's throwaway key, the N spent
 * tokens, and the pre-built encrypted attribution. PURE and key-free (it takes no long-lived secret),
 * so it can run OUTSIDE the keystore guard — the attribution, which does need the real key, is built
 * by the caller first (see BlindSigner, which must build `attr` before pricing the event so it can
 * count the attr's bytes toward the weight-priced token cost). Emits one stiq_token/stiq_sig pair per
 * spent token; a weight-priced post carries several, a plain note carries one.
 *
 * @param unsigned the content event to post (kind/content/tags preserved)
 * @param tokens the tokens spent from the wallet (>= the event's weight-priced cost)
 * @param throwaway the fresh per-post key the event is signed by
 * @param attr the encrypted stiq_attr attribution (built from the real key by the caller)
 */
export function assembleBlindEvent(
  unsigned: UnsignedEvent,
  tokens: readonly Token[],
  throwaway: Uint8Array,
  attr: string,
): Event {
  const tags: string[][] = [...unsigned.tags];
  for (const t of tokens) {
    tags.push([TAG_TOKEN, bytesToBase64(t.token)]);
    tags.push([TAG_SIG, bytesToBase64(t.sig)]);
  }
  tags.push([TAG_ATTR, attr]);
  return finalizeEvent(
    {
      kind: unsigned.kind,
      created_at: unsigned.created_at ?? Math.floor(Date.now() / 1000),
      tags,
      content: unsigned.content,
    },
    throwaway,
  );
}

/**
 * Convenience wrapper: generate a throwaway key, build the attribution from the real key, and
 * assemble a blind post spending `tokens`. Used by the single-token path and tests.
 *
 * @param unsigned the content event to post (its kind/content/tags are preserved)
 * @param tokens the tokens spent from the wallet
 * @param realSecretKey the author's long-lived key (signs only the encrypted attestation)
 * @param communityKey the shared community key the attribution is encrypted under
 * @param meta optional display name + gradient to embed for member-side rendering
 */
export function toBlindEvent(
  unsigned: UnsignedEvent,
  tokens: readonly Token[],
  realSecretKey: Uint8Array,
  communityKey: Uint8Array,
  meta: AttributionMeta = {},
): Event {
  const throwaway = generateSecretKey();
  const attr = buildAttribution(realSecretKey, getPublicKey(throwaway), communityKey, meta);
  return assembleBlindEvent(unsigned, tokens, throwaway, attr);
}

/** True if `event` is a blind post (carries an anti-spam token). */
export function isBlindPost(event: {tags: string[][]}): boolean {
  return event.tags.some(t => t[0] === TAG_TOKEN && t[1]);
}

/**
 * Recover the real author of a blind post for member-side rendering/moderation. Returns null for
 * a non-blind event, a missing/invalid attribution, or the wrong community key — callers then
 * fall back to treating it as anonymous.
 */
export function readBlindAuthor(
  event: {pubkey: string; tags: string[][]},
  communityKey: Uint8Array,
): Attribution | null {
  const attr = event.tags.find(t => t[0] === TAG_ATTR && t[1])?.[1];
  return parseAttribution(attr, event.pubkey, communityKey);
}

/** How a blind post's body resolved for rendering. */
export interface ResolvedContent {
  /** The plaintext body — '' when the body is sealed and this device hasn't unlocked its epoch. */
  text: string;
  /** True when the body is sealed under a content epoch key this device has not unlocked. */
  locked: boolean;
}

/**
 * True if `event`'s body is sealed under a content epoch key. Requires BOTH the NIP-44 marker AND
 * that the event is a blind post (carries a token): a content seal is only ever produced by
 * BlindSigner on a blind post, and the marker itself is shared with private-space encryption
 * (channels/groupCrypto). Gating on isBlindPost makes this predicate immune to that collision, so a
 * private-space message that ever reached this render path can never be mis-read as a sealed body.
 */
export function isSealedContent(event: {tags: string[][]}): boolean {
  if (!isBlindPost(event)) return false;
  return event.tags.some(t => t[0] === TAG_ENC && t[1] === ENC_NIP44);
}

/** The epoch named by a sealed post's `ke` tag, or null when absent/malformed. */
export function contentEpochOf(event: {tags: string[][]}): number | null {
  const keRaw = event.tags.find(t => t[0] === TAG_KE && t[1])?.[1];
  if (keRaw === undefined) return null;
  const epoch = Number(keRaw);
  return Number.isInteger(epoch) && epoch >= 0 ? epoch : null;
}

/**
 * Cheap (no-decrypt) lock classification for cache keys: '' for a plaintext post, 'u' when the
 * body is sealed and this device has unlocked its epoch, 'L' when sealed and still locked. Feeding
 * this into a per-post render cache key makes a later unlock (L→u) rebuild the item.
 */
export function contentLockState(event: {tags: string[][]}): '' | 'u' | 'L' {
  if (!isSealedContent(event)) return '';
  const epoch = contentEpochOf(event);
  if (epoch === null) return 'L';
  return hasContentEpochKey(epoch) ? 'u' : 'L';
}

/**
 * Resolve a blind post's body for rendering. A plaintext post (no `['encrypted','nip44']` marker)
 * passes through unchanged. A sealed post is decrypted with the content epoch key named by its
 * `ke` tag when this device has unlocked that epoch; otherwise it is reported LOCKED — never
 * rendered as ciphertext — so the UI can offer to spend a read-token and unlock the window.
 */
export function resolveContent(event: {content: string; tags: string[][]}): ResolvedContent {
  if (!isSealedContent(event)) return {text: event.content, locked: false};
  const keRaw = event.tags.find(t => t[0] === TAG_KE && t[1])?.[1];
  const epoch = keRaw === undefined ? NaN : Number(keRaw);
  if (!Number.isInteger(epoch) || epoch < 0) return {text: '', locked: true};
  const key = getContentEpochKey(epoch);
  if (!key) return {text: '', locked: true};
  try {
    return {text: decryptForSpace(event.content, key), locked: false};
  } catch {
    // undecryptable (tampered / wrong key) — treat as locked rather than render ciphertext
    return {text: '', locked: true};
  }
}
