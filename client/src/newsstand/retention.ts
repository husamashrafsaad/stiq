/**
 * Retention sweeper (NEWSSTAND_ARCHITECTURE.md §3, BACKEND.md §5).
 *
 * Every issue is a bundle (MBs), so the retention CLOCK is the primary storage control — not the
 * count-based event prune. A filed issue's bundle + cover data are deleted at `readAt + retention`;
 * a minimal tombstone (id, issuer, title, date) is kept so the archive grid shows an "expired" card
 * without ever silently re-downloading. The `read` set is retained so selection never re-surfaces a
 * swept issue.
 */
import type {BundleStore} from './bundleStore';
import type {NewsstandStore} from './store';
import type {RetentionPref} from './types';

/** Retention window in seconds. 'forever' never expires. */
export function retentionSeconds(pref: RetentionPref): number {
  switch (pref) {
    case '1w':
      return 7 * 86400;
    case '1m':
      return 30 * 86400;
    case '6m':
      return 182 * 86400;
    case '1y':
      return 365 * 86400;
    case 'forever':
      return Infinity;
  }
}

/**
 * Pure: the filed issue ids whose retention window has elapsed by `now` (unix seconds). Returns [] for
 * 'forever'. `readAt` maps issue id → filed-at time.
 */
export function issuesToSweep(readAt: Record<string, number>, pref: RetentionPref, now: number): string[] {
  const window = retentionSeconds(pref);
  if (!Number.isFinite(window)) {
    return [];
  }
  const out: string[] = [];
  for (const [id, filedAt] of Object.entries(readAt)) {
    if (now - filedAt >= window) {
      out.push(id);
    }
  }
  return out;
}

/**
 * Execute a retention sweep: for each expired filed issue, keep a tombstone, drop its manifest, and
 * delete its bundle bytes. `read`/`readAt` are left intact so the issue stays filed and is never
 * re-downloaded. Returns the swept ids. Best-effort per issue.
 */
export async function sweepRetention(
  store: NewsstandStore,
  bundles: BundleStore,
  now: number,
): Promise<string[]> {
  const prefs = await store.prefs();
  const readAt = await store.readAt();
  const expired = issuesToSweep(readAt, prefs.retention, now);

  for (const id of expired) {
    const issue = await store.issue(id);
    if (issue) {
      await store.addTombstone({
        id: issue.id,
        issuer: issue.issuer,
        title: issue.title,
        publishedAt: issue.publishedAt,
        expiredAt: now,
      });
      await store.removeIssue(id);
    }
    await bundles.delete(id);
  }
  return expired;
}
