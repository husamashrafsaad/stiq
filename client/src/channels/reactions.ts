/**
 * Per-channel emoji reactions.
 *
 * The channel owner configures an emoji set in the channel definition (see {@link Channel.reactions}).
 * Each broadcast renders those emojis as one-tap chips; a tap publishes a NIP-25 kind-7 reaction
 * whose `content` is the emoji and whose `e` tag is the message. Tallying counts one reaction per
 * pubkey per emoji (latest wins), and flags the ones the viewer themselves added.
 */
import {Kind} from '../nostr/events';
import type {Event} from 'nostr-tools/pure';
import type {UnsignedEvent} from '../keys/keystore';
import {resolveAuthorPubkey} from '../blind/identity';

/** Build an unsigned kind-7 reaction carrying `emoji` as its content, targeting a broadcast. */
export function buildEmojiReaction(messageId: string, messagePubkey: string, emoji: string): UnsignedEvent {
  return {
    kind: Kind.Reaction,
    created_at: Math.floor(Date.now() / 1000),
    tags: [
      ['e', messageId],
      ['p', messagePubkey],
    ],
    content: emoji,
  };
}

export interface EmojiTally {
  emoji: string;
  count: number;
  /** Whether the viewer has this reaction on the message. */
  mine: boolean;
  /** Hex pubkeys that reacted with this emoji (for a "who reacted" list). */
  pubkeys: string[];
}

/**
 * Tally kind-7 reactions for one message against the channel's configured emoji set, preserving the
 * configured order. `events` may contain reactions for other messages/emojis — they're ignored.
 * One reaction per (pubkey, emoji) is counted, so a double-tap can't inflate a count.
 */
export function tallyEmojiReactions(
  events: ReadonlyArray<Event>,
  emojis: ReadonlyArray<string>,
  viewerPubkey?: string | null,
): EmojiTally[] {
  // emoji → set of pubkeys that reacted with it, and whether the viewer is among them.
  const byEmoji = new Map<string, Set<string>>();
  const mine = new Set<string>();
  const allowed = new Set(emojis);
  for (const ev of events) {
    if (ev.kind !== Kind.Reaction) continue;
    const emoji = ev.content.trim();
    if (!allowed.has(emoji)) continue;
    // Fold on the RESOLVED author: a public-channel reaction rides the blind path (throwaway
    // signer + encrypted attribution), so the raw pubkey is a fresh key per tap — dedup and
    // `mine` must use the attributed member. Attributed reactions resolve to their own pubkey.
    const voter = resolveAuthorPubkey(ev);
    let set = byEmoji.get(emoji);
    if (!set) { set = new Set(); byEmoji.set(emoji, set); }
    set.add(voter);
    if (viewerPubkey && voter === viewerPubkey) mine.add(emoji);
  }
  return emojis.map(emoji => {
    const set = byEmoji.get(emoji);
    return {emoji, count: set?.size ?? 0, mine: mine.has(emoji), pubkeys: set ? [...set] : []};
  });
}

/**
 * Tally kind-7 reactions for one message across ANY emoji present (no configured set) — used by
 * groups and DMs, where members react with any emoji from the ⋯ menu. Most-used first; one reaction
 * per (pubkey, emoji).
 */
export function tallyAllReactions(
  events: ReadonlyArray<Event>,
  viewerPubkey?: string | null,
): EmojiTally[] {
  const byEmoji = new Map<string, Set<string>>();
  const mine = new Set<string>();
  for (const ev of events) {
    if (ev.kind !== Kind.Reaction) continue;
    const emoji = ev.content.trim();
    if (!emoji) continue;
    // Same resolved-author fold as tallyEmojiReactions: group/DM reactions are npub-signed today
    // (resolve to themselves), but any blind-signed reaction still dedups by real member.
    const voter = resolveAuthorPubkey(ev);
    let set = byEmoji.get(emoji);
    if (!set) { set = new Set(); byEmoji.set(emoji, set); }
    set.add(voter);
    if (viewerPubkey && voter === viewerPubkey) mine.add(emoji);
  }
  return [...byEmoji.entries()]
    .map(([emoji, set]) => ({emoji, count: set.size, mine: mine.has(emoji), pubkeys: [...set]}))
    .sort((a, b) => b.count - a.count);
}
