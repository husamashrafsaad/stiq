/**
 * Relative-time formatting for dense lists. Shared by the feed/channels views,
 * which previously each carried a near-identical `relTime`/`relativeTime`.
 *
 * `nowMs` is injectable for deterministic tests; it defaults to the wall clock.
 */

/** Compact age: "now", "5m", "3h", "2d", "4mo". */
export function relTimeShort(ts: number, nowMs: number = Date.now()): string {
  const diff = Math.floor(nowMs / 1000) - ts;
  if (diff < 60) return 'now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h`;
  if (diff < 2592000) return `${Math.floor(diff / 86400)}d`;
  return `${Math.floor(diff / 2592000)}mo`;
}

/** Verbose age with suffix: "just now", "5m ago", "3h ago", "2d ago". */
export function relTimeAgo(ts: number, nowMs: number = Date.now()): string {
  const diff = Math.floor(nowMs / 1000) - ts;
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}
