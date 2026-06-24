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
  channels: ChannelSummary[];
  /** Posts + articles by this author (channels shown first in UI per the plan). */
  posts: FeedItem[];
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

function channelSummary(event: Event): ChannelSummary {
  const meta = safeJson(event.content);
  return {
    id: event.id,
    name: str(meta.name) ?? 'channel',
    about: str(meta.about),
    picture: str(meta.picture),
  };
}

/** Build a profile for `pubkey` from cached events. */
export function buildProfile(store: EventStore, pubkey: string): Profile {
  const [metadata] = store.query({kinds: [Kind.Metadata], authors: [pubkey], limit: 1});
  const meta = metadata ? safeJson(metadata.content) : {};
  const channels = store
    .query({kinds: [Kind.ChannelCreate], authors: [pubkey]})
    .map(channelSummary);

  const posts = store
    .query({kinds: [Kind.Post, Kind.Article], authors: [pubkey]})
    // Filter out channel comments (kind-1111 with context=channel tag) — they belong to
    // channels, not the profile post list.
    .filter(ev => !ev.tags.some(t => t[0] === 'context' && t[1] === 'channel'))
    .sort((a, b) => b.created_at - a.created_at)
    .map(ev => toFeedItem(ev));

  return {
    pubkey,
    npub: nip19.npubEncode(pubkey),
    name: str(meta.name),
    about: str(meta.about),
    picture: str(meta.picture),
    channels,
    posts,
  };
}
