/**
 * Feed view-model (PLAN.md §2 / Step 12). Turns cached events into render-ready items,
 * applying the moderation filter (Step 9). The same source feeds the main list and the
 * Moderation Log.
 */
import {nip19} from 'nostr-tools';
import type {Event} from 'nostr-tools/pure';
import type {EventStore} from '../nostr/store';
import {buildModeratedFeed} from '../moderation/filter';
import {postTags} from './tags';

export interface FeedItem {
  id: string;
  authorPubkey: string;
  author: string; // npub
  content: string;
  tags: string[];
  createdAt: number;
}

export interface ModeratedLogItem {
  item: FeedItem;
  moderatorNpub: string;
}

export interface Feed {
  items: FeedItem[];
  log: ModeratedLogItem[];
}

export function toFeedItem(event: Event): FeedItem {
  return {
    id: event.id,
    authorPubkey: event.pubkey,
    author: nip19.npubEncode(event.pubkey),
    content: event.content,
    tags: postTags(event),
    createdAt: event.created_at,
  };
}

/** Build the renderable feed (main list + moderation log) from the cache. */
export function buildFeed(store: EventStore, npubs?: readonly string[]): Feed {
  const {visible, moderationLog} = buildModeratedFeed(store, npubs);
  return {
    items: visible.map(toFeedItem),
    log: moderationLog.map(entry => ({
      item: toFeedItem(entry.post),
      moderatorNpub: entry.moderatorNpub,
    })),
  };
}

/** Filter feed items to those carrying a given tag (Step 15 will build the tag bar on this). */
export function itemsWithTag(items: FeedItem[], tag: string): FeedItem[] {
  return items.filter(item => item.tags.includes(tag));
}
