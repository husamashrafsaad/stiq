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
import {buildAttribution, parseAttribution, type Attribution, type AttributionMeta} from './attribution';
import type {Token} from './wallet';
import {TAG_ATTR, TAG_SIG, TAG_TOKEN} from './protocol';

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
