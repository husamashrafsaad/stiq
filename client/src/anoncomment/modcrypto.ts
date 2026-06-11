/**
 * Encrypt the author attribution to each moderator (PLAN.md §3.6 / Step 18).
 *
 * NIP-44 between the comment's EPHEMERAL key and each moderator pubkey. The ephemeral pubkey
 * is public (it signs the comment), so any moderator can derive the conversation key and
 * decrypt; non-moderators cannot (they lack a moderator private key). The plaintext is the
 * author-signed attribution event, which reveals the real author only to moderators.
 */
import {nip44} from 'nostr-tools';

export interface ModAttribution {
  mod: string; // moderator hex pubkey
  ciphertext: string;
}

export function encryptToMods(
  ephemeralSecretKey: Uint8Array,
  plaintext: string,
  moderatorPubkeys: readonly string[],
): ModAttribution[] {
  return moderatorPubkeys.map(mod => ({
    mod,
    ciphertext: nip44.encrypt(plaintext, nip44.getConversationKey(ephemeralSecretKey, mod)),
  }));
}

/** Moderator-side decrypt: derive the key from (moderator secret, ephemeral public). */
export function decryptFromMod(
  ciphertext: string,
  ephemeralPubkey: string,
  moderatorSecretKey: Uint8Array,
): string {
  return nip44.decrypt(ciphertext, nip44.getConversationKey(moderatorSecretKey, ephemeralPubkey));
}
