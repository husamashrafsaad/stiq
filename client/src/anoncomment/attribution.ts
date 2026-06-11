/**
 * Author attribution for anonymous comments (PLAN.md §3.6 / Step 18).
 *
 * An attribution is an event signed by the author's REAL key that binds their npub to the
 * ephemeral key used for one anonymous comment. It is never published in the clear — it is
 * encrypted to moderators (modcrypto.ts). A moderator decrypts it and verifies the binding;
 * because only the author can produce this signature, nobody can frame another member.
 */
import {verifyEvent, type Event} from 'nostr-tools/pure';
import type {UnsignedEvent} from '../keys/keystore';

export const KIND_COMMENT_ATTRIBUTION = 9012;

export interface AttributionSigner {
  sign(unsigned: UnsignedEvent): Promise<Event>;
}

export function buildAttribution(ephemeralPubkey: string, commentRootId: string): UnsignedEvent {
  return {
    kind: KIND_COMMENT_ATTRIBUTION,
    created_at: Math.floor(Date.now() / 1000),
    tags: [
      ['ephemeral', ephemeralPubkey],
      ['E', commentRootId],
    ],
    content: '',
  };
}

/** Author signs an attestation binding their npub to this ephemeral comment key. */
export function signAttribution(
  signer: AttributionSigner,
  ephemeralPubkey: string,
  commentRootId: string,
): Promise<Event> {
  return signer.sign(buildAttribution(ephemeralPubkey, commentRootId));
}

/**
 * Recover the author from a decrypted attribution — but only if it validly binds to the
 * given ephemeral key (verified signature + matching `ephemeral` tag). Returns null otherwise.
 */
export function authorFromAttribution(attribution: Event, ephemeralPubkey: string): string | null {
  if (attribution.kind !== KIND_COMMENT_ATTRIBUTION) {
    return null;
  }
  if (!verifyEvent(attribution)) {
    return null;
  }
  const bound = attribution.tags.find(tag => tag[0] === 'ephemeral')?.[1];
  if (bound !== ephemeralPubkey) {
    return null;
  }
  return attribution.pubkey;
}
