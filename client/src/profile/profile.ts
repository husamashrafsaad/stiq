/**
 * Profiles (PLAN.md §3.8 / Step 19). A profile aggregates a pubkey's metadata (kind 0) and
 * the channels they own (kind 40). Reached only by tapping a post author — there is no
 * directory or search (enforced at the relay by RequireScopedDiscovery).
 */
import {nip19} from 'nostr-tools';
import type {Event} from 'nostr-tools/pure';
import {Kind} from '../nostr/events';
import type {EventStore} from '../nostr/store';
import {toFeedItem, type FeedItem} from '../feed/feed';
import {isStiqComment} from '../feed/comments';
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
  /** Posts + articles by this author (channels shown first in UI per the plan). */
  posts: FeedItem[];
  /** NIP-22 kind-1111 comments written by this author. */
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

  const allPosts = store.query({kinds: [Kind.Post, Kind.Article], authors: [pubkey]});
  const posts = allPosts
    .filter(ev => !isStiqComment(ev))
    .sort((a, b) => b.created_at - a.created_at)
    .map(ev => toFeedItem(ev));

  // Idea count = NIP-22 comments + hybrid kind-1 stiq-comment notes by this author.
  const ideaCount =
    store.query({kinds: [Kind.Comment], authors: [pubkey]}).length +
    allPosts.filter(ev => isStiqComment(ev)).length;

  return {
    pubkey,
    npub: nip19.npubEncode(pubkey),
    name: str(meta.name),
    about: str(meta.about),
    picture: str(meta.picture),
    channels,
    posts,
    ideaCount,
  };
}
