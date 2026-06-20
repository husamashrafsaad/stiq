/**
 * Local feed search — filters already-cached FeedItems by a query string.
 * No relay query; honors §3.8 no-directory guarantee.
 */
import type {FeedItem} from './feed';

/** Returns items whose content, title, tags, or author npub contain `query` (case-insensitive). */
export function searchFeed(items: FeedItem[], query: string): FeedItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return items;
  return items.filter(
    item =>
      item.content.toLowerCase().includes(q) ||
      item.title?.toLowerCase().includes(q) ||
      item.author.toLowerCase().includes(q) ||
      item.tags.some(t => t.toLowerCase().includes(q)),
  );
}
