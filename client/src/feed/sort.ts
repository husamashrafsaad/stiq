/**
 * Feed sorting + tag filtering. All computed over the already-built (cached) feed items —
 * switching sort/tag reorders with no refetch.
 *
 *   Rising  = velocity-based: votes cast closer to now weigh more (exponential decay).
 *   New     = newest first by creation time.
 *   Top     = highest net score (used in search).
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

/**
 * Velocity-based "Rising" score.
 *
 * Each vote contributes exp(-λ · Δt) where Δt is seconds since the vote was cast.
 * λ = 0.00005 gives a half-life of ~3.85 hours: a vote from 4 h ago has ~50% weight,
 * one from 10 days ago has ~1.3% weight. A small logarithmic base keeps posts with
 * many historical votes visible but below actively-rising ones.
 *
 *   λ = 0.00005  →  half-life ≈ 3.85 h
 *   base = ln(1 + |score|) * 0.1
 */
const LAMBDA = 0.00005;

function risingScore(item: FeedItem, now: number): number {
  const timestamps = item.voteTimestamps ?? [];
  const decayedSum = timestamps.reduce((sum, ts) => {
    return sum + Math.exp(-LAMBDA * Math.max(0, now - ts));
  }, 0);
  const base = Math.log(1 + Math.abs(item.score)) * 0.1;
  return decayedSum + base;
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
    case 'hot': {
      // Precompute each item's score once (O(N)) so the comparator does O(1) map lookups
      // instead of recomputing risingScore O(N log N) times. Output order is identical.
      const scores = new Map<string, number>(sorted.map(it => [it.id, risingScore(it, now)]));
      sorted.sort((a, b) => scores.get(b.id)! - scores.get(a.id)!);
      break;
    }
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
