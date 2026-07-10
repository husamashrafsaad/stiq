/**
 * Profiles (PLAN.md §3.8 / Step 19). A profile aggregates a pubkey's metadata (kind 0) and
 * the channels they own (kind 40). Reached only by tapping a post author — there is no
 * directory or search (enforced at the relay by RequireScopedDiscovery).
 *
 * Posts + ideaCount are NOT built here. Blind posts are signed by per-post THROWAWAY keys, so a
 * raw `{authors: [pubkey]}` store query (the old approach) never matches a blind author's real
 * npub — it only ever found non-blind content. AppRuntime.getProfile overlays both fields from the
 * already-resolved feed (FeedItem.authorPubkey, via resolveAuthorPubkey) instead, reusing the SAME
 * moderation path every other view renders through (visibleFeed) rather than a second, subtly
 * different filter. This module stays scoped to metadata + channels, which ARE correctly
 * raw-key-scoped (channels are real-key signed, never blind).
 */
import * as nip19 from 'nostr-tools/nip19';
import {Kind} from '../nostr/events';
import type {EventStore} from '../nostr/store';
import type {FeedItem} from '../feed/feed';
import {parseChannel} from '../channels/channels';

export interface ChannelSummary {
  id: string; // channel-create (kind 40) event id
  name: string;
  about?: string;
  picture?: string;
}

export interface Profile {
  pubkey: string;
  npub: string;
  name?: string;
  about?: string;
  picture?: string;
  /** Crafted identity gradient (relay-blind, set-once). Undefined → derive from pubkey seed. */
  gradient?: import('../media/gradient').GradientSpec;
  channels: ChannelSummary[];
  /** Posts + articles by this author (channels shown first in UI per the plan). Populated by
   *  AppRuntime.getProfile from the resolved feed — always [] straight out of buildProfile. */
  posts: FeedItem[];
  /** NIP-22 kind-1111 comments (+ hybrid kind-1 stiq-comments) by this author, resolved. Populated
   *  by AppRuntime.getProfile — always 0 straight out of buildProfile. */
  ideaCount: number;
}

function safeJson(content: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(content) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}


/** Build a profile for `pubkey` from cached events. */
export function buildProfile(store: EventStore, pubkey: string): Profile {
  const [metadata] = store.query({kinds: [Kind.Metadata], authors: [pubkey], limit: 1});
  const meta = metadata ? safeJson(metadata.content) : {};
  // NIP-53 channels (addressable kind 30311), deduped by coordinate (latest wins).
  const byCoord = new Map<string, ChannelSummary>();
  for (const ev of store.query({kinds: [Kind.LiveActivity], authors: [pubkey]})) {
    const ch = parseChannel(ev);
    if (ch) byCoord.set(ch.id, {id: ch.id, name: ch.name, about: ch.about, picture: ch.picture});
  }
  const channels = [...byCoord.values()];

  return {
    pubkey,
    npub: nip19.npubEncode(pubkey),
    name: str(meta.name),
    about: str(meta.about),
    picture: str(meta.picture),
    channels,
    // Resolved (blind-attribution-aware) by AppRuntime.getProfile — see the module doc comment.
    posts: [],
    ideaCount: 0,
  };
}
