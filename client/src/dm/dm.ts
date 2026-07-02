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
import {createRumor, createSeal} from 'nostr-tools/nip59';
import {finalizeEvent, generateSecretKey, getPublicKey} from 'nostr-tools/pure';
import type {Event} from 'nostr-tools/pure';
import {v2 as nip44} from 'nostr-tools/nip44';
import {sha256} from '@noble/hashes/sha2.js';
import {utf8ToBytes} from '@noble/hashes/utils.js';
import {NativeModules} from 'react-native';
import {Kind} from '../nostr/events';
import type {EmojiTally} from '../channels/reactions';

/** Inner rumor kind for a DM reaction (NIP-25). Distinguishes it from a kind-14 chat message. */
export const DM_REACTION_KIND = 7;

interface PowNativeModule {
  minePow(serialized: string, nonceOffset: number, nonceWidth: number, difficulty: number): Promise<string>;
}
const StiqPow = (NativeModules as {StiqPow?: PowNativeModule}).StiqPow;

export interface DirectMessage {
  /** Gift-wrap event id (stable handle for the cached envelope) — differs per recipient. */
  id: string;
  /**
   * Inner RUMOR id — the ONLY identifier both parties share for the same message (each side holds
   * its own gift wrap with a different `id`). Reactions and replies reference this so they associate
   * across the two participants.
   */
  rumorId: string;
  /** Sender hex pubkey (recovered only by the recipient). */
  sender: string;
  text: string;
  createdAt: number;
  /** Delivery status slot — populated by the DM backend when available. */
  status?: 'sending' | 'sent' | 'failed';
  /** Rumor id of the message this one replies to (from the inner rumor's `e` tag), if any. */
  replyTo?: string;
  /**
   * Present when this decrypted item is a REACTION (inner kind-7), not a chat message: the target
   * message's rumor id + the emoji. The DM backend folds these onto the target message's `reactions`
   * and does not render them as messages.
   */
  reaction?: {targetRumorId: string; emoji: string};
  /** Reaction tallies attached to a chat message for display (who reacted). */
  reactions?: EmojiTally[];
}

/** Seal a message to a recipient, returning the kind-1059 gift wrap to publish. */
export function sealDM(senderSecretKey: Uint8Array, recipientPubkey: string, text: string): Event {
  return wrapEvent(senderSecretKey, {publicKey: recipientPubkey}, text);
}

// NIP-17 chat message rumor kind.
const KIND_CHAT = 14;
// NIP-59 randomizes the wrap timestamp up to 2 days in the past to hide send time.
const TWO_DAYS = 2 * 24 * 60 * 60;
const randomPastTimestamp = (): number =>
  Math.round(Date.now() / 1000 - Math.random() * TWO_DAYS);

/**
 * Build the inner (kind-13) seal for a DM, signed by the sender. This needs the sender's
 * secret key; the outer wrap (mined below) does not, so callers seal under the key guard and
 * mine outside it.
 */
export function createDmSeal(
  senderSecretKey: Uint8Array,
  recipientPubkey: string,
  text: string,
  replyTo?: string,
): {seal: Event; rumorId: string} {
  const tags: string[][] = [['p', recipientPubkey]];
  // A reply quotes its parent via an `e` tag (the parent's RUMOR id) INSIDE the encrypted rumor, so
  // the relay never learns the thread structure. The recipient resolves it on decrypt.
  if (replyTo) tags.push(['e', replyTo]);
  const rumor = createRumor({kind: KIND_CHAT, content: text, tags}, senderSecretKey);
  return {seal: createSeal(rumor, senderSecretKey, recipientPubkey), rumorId: rumor.id};
}

/**
 * Build the inner seal for a DM REACTION (kind-7) targeting a message by its shared RUMOR id. Same
 * gift-wrap transport as a chat message (sealed to the peer, PoW-mined), so the relay only ever sees
 * an anonymous wrap. The recipient folds it onto the target message via {@link openDM}.
 */
export function createDmReactionSeal(
  senderSecretKey: Uint8Array,
  recipientPubkey: string,
  targetRumorId: string,
  emoji: string,
): {seal: Event; rumorId: string} {
  const tags: string[][] = [['p', recipientPubkey], ['e', targetRumorId]];
  const rumor = createRumor({kind: DM_REACTION_KIND, content: emoji, tags}, senderSecretKey);
  return {seal: createSeal(rumor, senderSecretKey, recipientPubkey), rumorId: rumor.id};
}

// Fixed-width zero-padded nonce so the serialized byte length never changes during mining —
// lets us hash a single mutable buffer instead of re-serializing every attempt. 12 digits is
// far more than the millions of attempts a ~20-bit mine needs.
const NONCE_WIDTH = 12;

/** Leading zero bits of a raw 32-byte hash (NIP-13 difficulty), the relay's exact check. */
function leadingZeroBitsOf(hash: Uint8Array): number {
  let count = 0;
  for (let i = 0; i < hash.length; i++) {
    const byte = hash[i]!;
    if (byte === 0) {
      count += 8;
      continue;
    }
    return count + Math.clz32(byte) - 24;
  }
  return count;
}

/**
 * Pure-JS miner: pre-serializes once and rewrites only the nonce digit bytes, hashing the
 * buffer directly (no JSON.stringify per attempt). Used as a fallback when the native miner
 * isn't available (tests, non-Android builds). Returns the winning nonce as a decimal string.
 *
 * NOTE: Hermes is ~28x slower than V8 here, so this is impractical at difficulty 20 on a
 * phone — the native StiqPow module is used there. Kept for low difficulties (tests) and as a
 * correctness reference.
 */
async function mineJs(
  serialized: string,
  nonceOffset: number,
  nonceWidth: number,
  difficulty: number,
): Promise<string> {
  const buffer = utf8ToBytes(serialized);
  let count = 0;
  for (;;) {
    let n = ++count;
    for (let i = nonceOffset + nonceWidth - 1; i >= nonceOffset; i--) {
      buffer[i] = 48 + (n % 10);
      n = Math.floor(n / 10);
    }
    if (leadingZeroBitsOf(sha256(buffer)) >= difficulty) break;
    if ((count & 0xffff) === 0) {
      await new Promise<void>(resolve => setTimeout(resolve, 0));
    }
  }
  return String(count);
}

/**
 * Assemble the outer NIP-59 gift wrap (kind 1059) around a seal AND mine the NIP-13 proof-of-
 * work our relay requires. The wrap is signed by a throwaway ephemeral key, so mining runs
 * outside the sender-key guard.
 *
 * Mining is delegated to the native StiqPow module (hardware SHA-256, sub-second) when present,
 * falling back to the pure-JS miner otherwise. The event is pre-serialized with a fixed-width
 * zero-padded nonce placeholder so the miner only rewrites those digits. Returns the signed,
 * PoW-bearing gift wrap ready to publish.
 */
export async function mineGiftWrap(
  seal: Event,
  recipientPubkey: string,
  difficulty: number,
): Promise<Event> {
  const ephemeralSecretKey = generateSecretKey();
  const conversationKey = nip44.utils.getConversationKey(ephemeralSecretKey, recipientPubkey);
  const placeholder = '0'.repeat(NONCE_WIDTH);
  const unsigned = {
    kind: Kind.GiftWrap,
    pubkey: getPublicKey(ephemeralSecretKey),
    created_at: randomPastTimestamp(),
    content: nip44.encrypt(JSON.stringify(seal), conversationKey),
    // The nonce value starts as a zero-padded placeholder; mining only rewrites these digits.
    tags: [['p', recipientPubkey], ['nonce', placeholder, String(difficulty)]] as string[][],
  };

  // NIP-01 serialization. Everything up to and including the nonce is ASCII (hex keys, digits),
  // so the placeholder's char offset equals its byte offset.
  const serialized = JSON.stringify([
    0,
    unsigned.pubkey,
    unsigned.created_at,
    unsigned.kind,
    unsigned.tags,
    unsigned.content,
  ]);
  const nonceOffset = serialized.indexOf(placeholder);

  const count = StiqPow
    ? await StiqPow.minePow(serialized, nonceOffset, NONCE_WIDTH, difficulty)
    : await mineJs(serialized, nonceOffset, NONCE_WIDTH, difficulty);

  // Commit the winning nonce, then finalizeEvent recomputes the identical id and signs it.
  unsigned.tags[1]![1] = count.padStart(NONCE_WIDTH, '0');
  return finalizeEvent(unsigned, ephemeralSecretKey);
}

/** Open a gift wrap addressed to us. Throws if it is not decryptable with our key. */
export function openDM(wrap: Event, recipientSecretKey: Uint8Array): DirectMessage {
  const rumor = unwrapEvent(wrap, recipientSecretKey);
  const eTag = rumor.tags.find(t => t[0] === 'e' && t[1])?.[1];
  // A kind-7 rumor is a REACTION targeting `eTag` (a rumor id); a kind-14 rumor is a chat message
  // whose `eTag` (if any) is a reply reference.
  if (rumor.kind === DM_REACTION_KIND) {
    return {
      id: wrap.id,
      rumorId: rumor.id,
      sender: rumor.pubkey,
      text: '',
      createdAt: rumor.created_at,
      reaction: {targetRumorId: eTag ?? '', emoji: rumor.content},
    };
  }
  return {
    id: wrap.id,
    rumorId: rumor.id,
    sender: rumor.pubkey,
    text: rumor.content,
    createdAt: rumor.created_at,
    ...(eTag ? {replyTo: eTag} : {}),
  };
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
