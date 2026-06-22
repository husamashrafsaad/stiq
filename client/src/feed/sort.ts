/**
 * Feed sorting + tag filtering (PLAN.md §2 / Step 15). All computed over the already-built
 * (cached) feed items — switching sort/tag reorders with no refetch.
 *
 *   New = newest first; Top = highest score; Hot = score with recency decay.
 */
import type {FeedItem} from './feed';

export type SortMode = 'hot' | 'new' | 'top';

export interface FeedView {
  /** Single-tag filter (legacy). Prefer `tags` for multi-select. */
  tag?: string | null;
  /** Multi-select tag filter — an item must carry ALL of these (AND). */
  tags?: string[];
  sort: SortMode;
}

const HOT_GRAVITY = 1.8;

/** Hacker-News-style hotness: score decayed by age. */
function hotness(item: FeedItem, now: number): number {
  const ageHours = Math.max(0, (now - item.createdAt) / 3600);
  return item.score / Math.pow(ageHours + 2, HOT_GRAVITY);
}

export function sortFeed(
  items: FeedItem[],
  mode: SortMode,
  now: number = Math.floor(Date.now() / 1000),
): FeedItem[] {
  const sorted = items.slice();
  switch (mode) {
    case 'new':
      sorted.sort((a, b) => b.createdAt - a.createdAt);
      break;
    case 'top':
      sorted.sort((a, b) => b.score - a.score || b.createdAt - a.createdAt);
      break;
    case 'hot':
      sorted.sort((a, b) => hotness(b, now) - hotness(a, now));
      break;
  }
  return sorted;
}

/** Filter by the selected tag(s) (AND, if any), then sort. */
export function arrangeFeed(items: FeedItem[], view: FeedView, now?: number): FeedItem[] {
  const selected = view.tags && view.tags.length > 0 ? view.tags : view.tag ? [view.tag] : [];
  const filtered =
    selected.length > 0
      ? items.filter(item => selected.every(t => item.tags.includes(t)))
      : items;
  return sortFeed(filtered, view.sort, now);
}

export interface TagCount {
  tag: string;
  count: number;
}

/** Distinct tags across the feed with counts, most common first. */
export function feedTags(items: FeedItem[]): TagCount[] {
  const counts = new Map<string, number>();
  for (const item of items) {
    for (const tag of item.tags) {
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([tag, count]) => ({tag, count}))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}
