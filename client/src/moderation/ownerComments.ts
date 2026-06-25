/**
 * Owner-scoped comment moderation.
 *
 * A content owner moderates comments on THEIR OWN posts/channel (not globally):
 *   1. "Move to mod log" — the owner publishes a NIP-56 kind-1984 report targeting a comment;
 *      that comment is hidden from the thread for everyone honouring it.
 *   2. "Block user" — the owner maintains a NIP-51 kind-10000 mute list; any comment under the
 *      owner's content authored by a muted pubkey is hidden automatically.
 *
 * All of this is owner-scoped: only reports/mutes published by the *root content's owner* apply
 * to that content's thread. Purely client-enforced over standard relay-stored events.
 */
import type {Event} from '../nostr/events';
import {Kind} from '../nostr/events';
import type {EventStore} from '../nostr/store';
import type {UnsignedEvent} from '../keys/keystore';

/** Build/replace the owner's NIP-51 mute list (kind 10000) from a set of blocked pubkeys. */
export function buildMuteList(pubkeys: readonly string[]): UnsignedEvent {
  const seen = new Set<string>();
  const tags: string[][] = [];
  for (const pk of pubkeys) {
    if (pk && !seen.has(pk)) {
      seen.add(pk);
      tags.push(['p', pk]);
    }
  }
  return {kind: Kind.MuteList, created_at: Math.floor(Date.now() / 1000), tags, content: ''};
}

/** Pubkeys muted by `ownerPubkey`, from their latest kind-10000 list. */
export function blockedPubkeys(store: EventStore, ownerPubkey: string): Set<string> {
  const latest = store
    .query({kinds: [Kind.MuteList], authors: [ownerPubkey]})
    .sort((a, b) => b.created_at - a.created_at)[0];
  const out = new Set<string>();
  if (latest) {
    for (const t of latest.tags) if (t[0] === 'p' && t[1]) out.add(t[1]);
  }
  return out;
}

/** Comment ids reported (kind-1984) by `ownerPubkey` — i.e. moved to the mod log. */
export function ownerReportedIds(store: EventStore, ownerPubkey: string): Set<string> {
  const out = new Set<string>();
  for (const r of store.query({kinds: [Kind.Report], authors: [ownerPubkey]})) {
    for (const t of r.tags) if (t[0] === 'e' && t[1]) out.add(t[1]);
  }
  return out;
}

export interface OwnerModeration {
  reported: Set<string>;
  blocked: Set<string>;
}

/** Load the owner-moderation context for a thread whose root content is owned by `ownerPubkey`. */
export function ownerModerationFor(store: EventStore, ownerPubkey: string | undefined): OwnerModeration {
  if (!ownerPubkey) return {reported: new Set(), blocked: new Set()};
  return {
    reported: ownerReportedIds(store, ownerPubkey),
    blocked: blockedPubkeys(store, ownerPubkey),
  };
}

/** Whether a comment is hidden by the owner (reported directly, or authored by a blocked user). */
export function isCommentHidden(comment: Event, mod: OwnerModeration): boolean {
  return mod.reported.has(comment.id) || mod.blocked.has(comment.pubkey);
}
