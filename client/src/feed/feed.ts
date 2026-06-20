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
import {scoreForPost} from './voting';
import {postIdentifier} from './identifier';
import {Kind} from '../nostr/events';

export interface FeedItem {
  id: string;
  authorPubkey: string;
  author: string; // npub
  /** Nostr event kind (1 = note, 30023 = NIP-23 article). */
  kind: number;
  /** Shareable NIP-19 identifier (nevent for notes, naddr for articles). */
  identifier: string;
  /** Article title (NIP-23 `title` tag). Undefined for plain kind-1 posts. */
  title?: string;
  content: string;
  tags: string[];
  createdAt: number;
  /** Aggregated vote score (Step 13). 0 when built without a store. */
  score: number;
  /** Number of threaded replies (kind 1111). Omitted when not computed. */
  commentCount?: number;
  /** First embedded image URL extracted from content or `imeta` tags. */
  imageUrl?: string;
}

export interface ModeratedLogItem {
  item: FeedItem;
  moderatorNpub: string;
}

export interface Feed {
  items: FeedItem[];
  log: ModeratedLogItem[];
}

const IMAGE_URL_RE = /!\[.*?\]\((https?:\/\/\S+?)\)|(?<![(\[])https?:\/\/\S+?\.(?:jpg|jpeg|png|gif|webp)(?:[?#]\S*)?(?=\s|$)/i;

function extractImageUrl(event: Event): string | undefined {
  // Prefer imeta tag (NIP-92)
  const imeta = event.tags.find(t => t[0] === 'imeta');
  if (imeta) {
    const urlPart = imeta.find(p => p.startsWith('url '));
    if (urlPart) return urlPart.slice(4);
  }
  const match = IMAGE_URL_RE.exec(event.content);
  return match ? (match[1] ?? match[0]) : undefined;
}

function extractTitle(event: Event): string | undefined {
  const titleTag = event.tags.find(t => t[0] === 'title' && t[1]);
  return titleTag?.[1];
}

export function toFeedItem(event: Event, score = 0, commentCount?: number): FeedItem {
  return {
    id: event.id,
    authorPubkey: event.pubkey,
    author: nip19.npubEncode(event.pubkey),
    kind: event.kind,
    identifier: postIdentifier(event),
    title: extractTitle(event),
    content: event.content,
    tags: postTags(event),
    createdAt: event.created_at,
    score,
    commentCount,
    imageUrl: extractImageUrl(event),
  };
}

/** Build the renderable feed (main list + moderation log) from the cache, with vote scores. */
export function buildFeed(store: EventStore, npubs?: readonly string[]): Feed {
  const {visible, moderationLog} = buildModeratedFeed(store, npubs);

  // One pass over all kind-1111 events to build a post→commentCount map
  const allComments = store.query({kinds: [Kind.Comment]});
  const countMap = new Map<string, number>();
  for (const c of allComments) {
    const rootTag = c.tags.find(t => t[0] === 'E' && t[1]);
    if (rootTag?.[1]) {
      countMap.set(rootTag[1], (countMap.get(rootTag[1]) ?? 0) + 1);
    }
  }

  return {
    items: visible.map(post =>
      toFeedItem(post, scoreForPost(store, post.id).score, countMap.get(post.id)),
    ),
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
