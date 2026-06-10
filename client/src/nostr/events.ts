/**
 * Nostr event kinds used by stiq, mapped to the standards in proto/README.md.
 */
import type {Event} from 'nostr-tools/pure';

export type {Event};

export const Kind = {
  /** Post — single-community feed item (NIP-01), carries `t` tags (NIP-12). */
  Post: 1,
  /** Reaction — up/down vote (NIP-25). */
  Reaction: 7,
  /** Comment — threaded reply (NIP-22). */
  Comment: 1111,
  /** Report — moderation "remove" (NIP-56). */
  Report: 1984,
  /** Gift wrap — sealed DM envelope (NIP-17). */
  GiftWrap: 1059,
} as const;

export type KindValue = (typeof Kind)[keyof typeof Kind];

/**
 * Kinds the client subscribes to on the feed. kind 1059 (DMs) is included so the inbox
 * (Step 16/17) receives gift wraps over the same connection.
 */
export const SUBSCRIBED_KINDS: number[] = [
  Kind.Post,
  Kind.Reaction,
  Kind.Comment,
  Kind.Report,
  Kind.GiftWrap,
];

export function isSubscribedKind(kind: number): boolean {
  return SUBSCRIBED_KINDS.includes(kind);
}
