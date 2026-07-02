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
 * Assemble a signed blind post from `unsigned` content. The returned event is signed by a
 * throwaway key and carries `stiq_token`/`stiq_sig` (anti-spam) and `stiq_attr` (encrypted
 * author). It is ready to publish exactly like any other event.
 *
 * @param unsigned the content event to post (its kind/content/tags are preserved)
 * @param token a token spent from the wallet
 * @param realSecretKey the author's long-lived key (signs only the encrypted attestation)
 * @param communityKey the shared community key the attribution is encrypted under
 * @param meta optional display name + gradient to embed for member-side rendering
 */
export function toBlindEvent(
  unsigned: UnsignedEvent,
  token: Token,
  realSecretKey: Uint8Array,
  communityKey: Uint8Array,
  meta: AttributionMeta = {},
): Event {
  const throwaway = generateSecretKey();
  const throwawayPubkey = getPublicKey(throwaway);
  const attr = buildAttribution(realSecretKey, throwawayPubkey, communityKey, meta);
  const tags: string[][] = [
    ...unsigned.tags,
    [TAG_TOKEN, bytesToBase64(token.token)],
    [TAG_SIG, bytesToBase64(token.sig)],
    [TAG_ATTR, attr],
  ];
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
