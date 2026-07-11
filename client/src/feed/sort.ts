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
  /** Multi-select tag filter — an item must carry ALL of these (AND). */
  tags?: string[];
  sort: SortMode;
}

// ── Organizer-tunable Rising ranking (kind-30078, d=stiq:ranking) ───────────────
export const KIND_RANKING = 30078;
export const RANKING_D_TAG = 'stiq:ranking';

export interface RankingConfig {
  /** Half-life (hours) of a vote's weight in the Rising sort. Lower = faster-moving feed. */
  halfLifeHours: number;
  /** How much a post's net score counts vs recent-vote velocity (0 = pure velocity). */
  scoreWeight: number;
}

/** Defaults reproduce the historical constants (λ=0.00005 ≈ 3.85 h half-life, score weight 0.1). */
export const DEFAULT_RANKING: RankingConfig = {halfLifeHours: 3.85, scoreWeight: 0.1};

interface RankingWire {
  hl?: number;
  sw?: number;
}

export function encodeRanking(r: RankingConfig): RankingWire {
  return {hl: r.halfLifeHours, sw: r.scoreWeight};
}

export function parseRanking(raw: unknown): RankingConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const w = raw as RankingWire;
  return {
    halfLifeHours:
      typeof w.hl === 'number' && w.hl > 0 && Number.isFinite(w.hl) ? w.hl : DEFAULT_RANKING.halfLifeHours,
    scoreWeight:
      typeof w.sw === 'number' && w.sw >= 0 && Number.isFinite(w.sw) ? w.sw : DEFAULT_RANKING.scoreWeight,
  };
}

/** Parse a kind-30078 event's content into a RankingConfig (null if malformed). */
export function parseRankingEvent(content: string): RankingConfig | null {
  try {
    return parseRanking(JSON.parse(content));
  } catch {
    return null;
  }
}

/**
 * Velocity-based "Rising" score, tuned by the organizer's RankingConfig.
 *
 * Each vote contributes exp(-λ · Δt) where Δt is seconds since the vote was cast, and
 * λ = ln(2) / (halfLifeHours · 3600). A smaller half-life makes the feed move faster (recent
 * votes dominate); `scoreWeight` adds a logarithmic base so posts with many historical votes
 * stay visible but below actively-rising ones. Defaults reproduce the historical λ=0.00005.
 */
const LN2 = Math.log(2);

function risingScore(item: FeedItem, now: number, ranking: RankingConfig): number {
  const lambda = LN2 / (ranking.halfLifeHours * 3600);
  const timestamps = item.voteTimestamps ?? [];
  const decayedSum = timestamps.reduce((sum, ts) => {
    return sum + Math.exp(-lambda * Math.max(0, now - ts));
  }, 0);
  const base = Math.log(1 + Math.abs(item.score)) * ranking.scoreWeight;
  return decayedSum + base;
}

export function sortFeed(
  items: FeedItem[],
  mode: SortMode,
  now: number = Math.floor(Date.now() / 1000),
  ranking: RankingConfig = DEFAULT_RANKING,
): FeedItem[] {
  const sorted = items.slice();
  // Effective recency key: the viewer's own posts carry a LOCAL-ONLY `sortAt` (true publish order in
  // ms) because their wire `created_at` is bucket-fuzzed and can invert for rapid own posts (audit
  // #48). Everyone else has sortAt undefined → falls back to createdAt. See FeedItem.sortAt.
  const at = (i: FeedItem): number => i.sortAt ?? i.createdAt;
  // Deterministic, stable tie-break for equal timestamps (event id is a globally-unique content hash),
  // so the feed order is stable across rebuilds instead of depending on stable-sort array order.
  const byId = (a: FeedItem, b: FeedItem): number => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
  switch (mode) {
    case 'new':
      sorted.sort((a, b) => at(b) - at(a) || byId(a, b));
      break;
    case 'top':
      sorted.sort((a, b) => b.score - a.score || at(b) - at(a) || byId(a, b));
      break;
    case 'hot': {
      // Precompute each item's score once (O(N)) so the comparator does O(1) map lookups
      // instead of recomputing risingScore O(N log N) times. Output order is identical.
      const scores = new Map<string, number>(sorted.map(it => [it.id, risingScore(it, now, ranking)]));
      sorted.sort((a, b) => scores.get(b.id)! - scores.get(a.id)!);
      break;
    }
  }
  return sorted;
}

/** Filter by the selected tag(s) (AND, if any), then sort. */
export function arrangeFeed(
  items: FeedItem[],
  view: FeedView,
  now?: number,
  ranking?: RankingConfig,
): FeedItem[] {
  const selected = view.tags ?? [];
  // OR semantics: a post is kept when it carries ANY of the selected tags (a union), not all of
  // them. Selecting more tags widens the feed rather than narrowing it to the intersection.
  const filtered =
    selected.length > 0
      ? items.filter(item => selected.some(t => item.tags.includes(t)))
      : items;
  return sortFeed(filtered, view.sort, now, ranking);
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
