/**
 * NIP-17 sealed direct messages (PLAN.md §3 / Step 16).
 *
 * Uses nostr-tools' vetted NIP-17 (seal via NIP-44, gift-wrap via NIP-59). The gift wrap
 * (kind 1059) is signed by an EPHEMERAL key, so the relay — and anyone watching — never
 * learns the sender. Only the recipient's key can unwrap it.
 *
 * Decrypted plaintext is never persisted (PLAN.md §4.1): only the sealed gift wraps live in
 * the cache; `readInbox` decrypts them in memory on demand.
 */
import {wrapEvent, unwrapEvent} from 'nostr-tools/nip17';
import type {Event} from 'nostr-tools/pure';
import {Kind} from '../nostr/events';

export interface DirectMessage {
  /** Gift-wrap event id (stable handle for the cached envelope). */
  id: string;
  /** Sender hex pubkey (recovered only by the recipient). */
  sender: string;
  text: string;
  createdAt: number;
  /** Delivery status slot — populated by the DM backend when available. */
  status?: 'sending' | 'sent' | 'failed';
}

/** Seal a message to a recipient, returning the kind-1059 gift wrap to publish. */
export function sealDM(senderSecretKey: Uint8Array, recipientPubkey: string, text: string): Event {
  return wrapEvent(senderSecretKey, {publicKey: recipientPubkey}, text);
}

/** Open a gift wrap addressed to us. Throws if it is not decryptable with our key. */
export function openDM(wrap: Event, recipientSecretKey: Uint8Array): DirectMessage {
  const rumor = unwrapEvent(wrap, recipientSecretKey);
  return {id: wrap.id, sender: rumor.pubkey, text: rumor.content, createdAt: rumor.created_at};
}

/** Decrypt every gift wrap meant for us; silently skip those that are not. Newest first. */
export function readInbox(wraps: Event[], recipientSecretKey: Uint8Array): DirectMessage[] {
  const messages: DirectMessage[] = [];
  for (const wrap of wraps) {
    if (wrap.kind !== Kind.GiftWrap) {
      continue;
    }
    try {
      messages.push(openDM(wrap, recipientSecretKey));
    } catch {
      // not addressed to us (or undecryptable) — ignore
    }
  }
  messages.sort((a, b) => b.createdAt - a.createdAt);
  return messages;
}
