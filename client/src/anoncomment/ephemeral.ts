/**
 * Anonymous comments (PLAN.md §3.6 / Step 18) — sub-step 18.1.
 *
 * A comment is signed by a FRESH per-comment ephemeral key, never the author's npub, so the
 * public (and anyone reading raw relay events) cannot link a comment to its author. Moderator
 * attribution (18.2-18.3), assembly (18.4), and PoW (18.5) are layered on next.
 */
import {finalizeEvent, generateSecretKey, getPublicKey, type Event} from 'nostr-tools/pure';
import {buildComment, type EventRef} from '../feed/comments';

export interface Ephemeral {
  secretKey: Uint8Array;
  pubkey: string;
}

/** A throwaway keypair used to sign exactly one anonymous comment. */
export function generateEphemeral(): Ephemeral {
  const secretKey = generateSecretKey();
  return {secretKey, pubkey: getPublicKey(secretKey)};
}

/**
 * Build a kind-1111 comment signed by the ephemeral key, with the usual NIP-22 root/parent
 * tags. The author is NOT referenced — that linkage is added (mod-only, encrypted) in 18.2+.
 */
export function buildAnonymousComment(
  ephemeral: Ephemeral,
  content: string,
  root: EventRef,
  parent: EventRef,
): Event {
  return finalizeEvent(buildComment(content, root, parent), ephemeral.secretKey);
}
