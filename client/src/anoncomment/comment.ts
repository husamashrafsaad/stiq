/**
 * Anonymous comment assembly + moderator reveal (PLAN.md §3.6 / Step 18).
 *
 * Public sees a kind-1111 comment signed by an ephemeral key (no author). Moderators can
 * decrypt the embedded attribution to recover the author. Relay admission is by NIP-13 PoW
 * (the ephemeral signer is not a bound member).
 */
import {finalizeEvent, type Event} from 'nostr-tools/pure';
import {buildComment, type EventRef} from '../feed/comments';
import {mineEvent} from '../dm/nip13';
import {generateEphemeral} from './ephemeral';
import {signAttribution, authorFromAttribution, type AttributionSigner} from './attribution';
import {encryptToMods, decryptFromMod} from './modcrypto';

export const TAG_MOD_ATTR = 'mod_attr';

/**
 * Build a fully-formed anonymous comment: ephemeral-signed, NIP-22 threaded, with the
 * author attribution encrypted to each moderator and NIP-13 PoW mined in.
 */
export async function createAnonymousComment(
  author: AttributionSigner,
  content: string,
  root: EventRef,
  parent: EventRef,
  moderatorPubkeys: readonly string[],
  powDifficulty: number,
): Promise<Event> {
  const ephemeral = generateEphemeral();

  // Author binds their npub to this ephemeral comment (never published in the clear).
  const attribution = await signAttribution(author, ephemeral.pubkey, root.id);
  const modAttrs = encryptToMods(
    ephemeral.secretKey,
    JSON.stringify(attribution),
    moderatorPubkeys,
  );

  const base = buildComment(content, root, parent);
  const tags = [...base.tags, ...modAttrs.map(a => [TAG_MOD_ATTR, a.mod, a.ciphertext])];

  const mined = mineEvent(
    {pubkey: ephemeral.pubkey, kind: base.kind, created_at: base.created_at, tags, content: base.content},
    powDifficulty,
  );
  return finalizeEvent(
    {kind: mined.kind, created_at: mined.created_at, tags: mined.tags, content: mined.content},
    ephemeral.secretKey,
  );
}

/** Comments never expose an author publicly. */
export function publicAuthor(): null {
  return null;
}

/** Moderator-only: recover the author of an anonymous comment, or null if not a moderator. */
export function revealAuthor(comment: Event, moderatorSecretKey: Uint8Array): string | null {
  for (const tag of comment.tags) {
    if (tag[0] !== TAG_MOD_ATTR || !tag[2]) {
      continue;
    }
    try {
      const attribution = JSON.parse(
        decryptFromMod(tag[2], comment.pubkey, moderatorSecretKey),
      ) as Event;
      const author = authorFromAttribution(attribution, comment.pubkey);
      if (author) {
        return author;
      }
    } catch {
      // ciphertext not addressed to this moderator — try the next tag
    }
  }
  return null;
}
