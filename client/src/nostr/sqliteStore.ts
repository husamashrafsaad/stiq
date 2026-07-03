/**
 * SqliteEventStore — persistent cache implementing EventStore (PLAN.md Step 5).
 *
 * SCAFFOLD: the SQLite driver (op-sqlite / react-native-quick-sqlite) is native and cannot
 * run in jest, so the in-memory store is used in tests. Wire this up during the native
 * build. The schema below is the contract.
 *
 *   CREATE TABLE IF NOT EXISTS events (
 *     id          TEXT PRIMARY KEY,
 *     pubkey      TEXT NOT NULL,
 *     created_at  INTEGER NOT NULL,
 *     kind        INTEGER NOT NULL,
 *     tags        TEXT NOT NULL,   -- JSON
 *     content     TEXT NOT NULL,
 *     sig         TEXT NOT NULL,
 *     raw         TEXT NOT NULL    -- full event JSON
 *   );
 *   CREATE INDEX IF NOT EXISTS idx_events_kind_created ON events(kind, created_at DESC);
 *
 * Notes:
 *  - INSERT OR IGNORE on id provides dedupe; the boolean `save` returns is `changes > 0`.
 *  - This cache holds ONLY public events and gift-wrapped (encrypted) DMs. Decrypted DM
 *    plaintext is never written here (PLAN.md §4.1 / Step 16), and the whole cache is wiped
 *    by the duress flow (Step 11).
 */
import type {Event} from 'nostr-tools/pure';
import type {EventStore, FeedQuery} from './store';

// The minimal surface we need from the native SQLite driver.
export interface SqliteDb {
  execute(sql: string, params?: unknown[]): {rows: {_array: unknown[]}; rowsAffected: number};
}

export class SqliteEventStore implements EventStore {
  // Per-kind + global version counters — the SAME O(1) mutation-tracking InMemoryEventStore exposes,
  // so upstream feed/channel caches (AppRuntime._cachedBuildFeed keys on versionOf(FEED_KINDS)) can
  // detect a change and recompute. WITHOUT these, versionOf is absent → SwappableEventStore's
  // passthrough returns a constant `base`, feedVer never advances on save, and an optimistic post is
  // silently swallowed by a stale feed-cache hit (renders only after a full reload). In-memory and
  // reset per store instance: they track intra-session changes, and a fresh instance (app restart /
  // community swap) always rebuilds the feed from scratch, so starting at 0 is correct.
  private _globalVersion = 0;
  private readonly _kindVersions = new Map<number, number>();

  constructor(private readonly db: SqliteDb) {
    this.db.execute(
      `CREATE TABLE IF NOT EXISTS events (
         id TEXT PRIMARY KEY, pubkey TEXT NOT NULL, created_at INTEGER NOT NULL,
         kind INTEGER NOT NULL, tags TEXT NOT NULL, content TEXT NOT NULL,
         sig TEXT NOT NULL, raw TEXT NOT NULL);`,
    );
    this.db.execute(
      'CREATE INDEX IF NOT EXISTS idx_events_kind_created ON events(kind, created_at DESC);',
    );
  }

  /** Increment the per-kind + global counters for `kind`. O(1). */
  private bumpKind(kind: number): void {
    this._globalVersion++;
    this._kindVersions.set(kind, (this._kindVersions.get(kind) ?? 0) + 1);
  }

  /** Monotonic global mutation counter (any kind). */
  version(): number {
    return this._globalVersion;
  }

  /** Current version for a single kind (0 if never mutated). */
  kindVersion(kind: number): number {
    return this._kindVersions.get(kind) ?? 0;
  }

  /** Combined counter that changes iff any of `kinds` was added/removed since the last read. */
  versionOf(kinds: number[]): number {
    let sum = 0;
    for (const k of kinds) sum += this._kindVersions.get(k) ?? 0;
    return sum;
  }

  save(event: Event): boolean {
    // Decide "is this a NEW row?" with an indexed PRIMARY-KEY existence check BEFORE the insert,
    // NOT from the driver's rowsAffected. This is the linchpin of ALL optimistic UI: a new save must
    // bumpKind so AppRuntime._cachedBuildFeed's versionOf(FEED_KINDS) advances and the feed rebuilds
    // (post/vote appear immediately). Gating the bump on `res.rowsAffected > 0` made that whole chain
    // hostage to the native driver reporting affected rows for an INSERT OR IGNORE — if op-sqlite's
    // executeSync ever returns rowsAffected 0/undefined for an insert (driver/SQLCipher/host-object
    // quirk, or the factory adapter's `?? 0` fallback), every optimistic render silently dies until a
    // cold reload. `has()` is an O(1) lookup on the id PK index, so this stays cheap and is correct
    // regardless of what the driver reports.
    const existed = this.has(event.id);
    this.db.execute(
      `INSERT OR IGNORE INTO events (id, pubkey, created_at, kind, tags, content, sig, raw)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?);`,
      [
        event.id,
        event.pubkey,
        event.created_at,
        event.kind,
        JSON.stringify(event.tags),
        event.content,
        event.sig,
        JSON.stringify(event),
      ],
    );
    if (!existed) this.bumpKind(event.kind); // keep feed/channel caches invalidating on new events
    return !existed;
  }

  has(id: string): boolean {
    return this.db.execute('SELECT 1 FROM events WHERE id = ?;', [id]).rows._array.length > 0;
  }

  getById(id: string): Event | undefined {
    const row = this.db.execute('SELECT raw FROM events WHERE id = ?;', [id]).rows._array[0] as
      | {raw: string}
      | undefined;
    return row ? (JSON.parse(row.raw) as Event) : undefined;
  }

  /**
   * Remove one cached event (a user-cancelled optimistic write, cancelSend). Without this override,
   * SwappableEventStore.remove -> inner.remove?.() was a no-op on the on-device sqlite store: a
   * cancelled failed post stayed in the encrypted cache AND its kind version never bumped, so it
   * lingered on the feed until a reload. We read the kind BEFORE deleting so the right per-kind
   * counter advances (invalidating the feed cache), matching InMemoryEventStore.remove. Existence is
   * decided by getById, not the driver's rowsAffected (same reason as save()).
   */
  remove(id: string): boolean {
    const existing = this.getById(id);
    if (!existing) return false;
    this.db.execute('DELETE FROM events WHERE id = ?;', [id]);
    this.bumpKind(existing.kind);
    return true;
  }

  query(q: FeedQuery): Event[] {
    const where: string[] = [];
    const params: unknown[] = [];
    if (q.kinds?.length) {
      where.push(`kind IN (${q.kinds.map(() => '?').join(',')})`);
      params.push(...q.kinds);
    }
    if (q.authors?.length) {
      where.push(`pubkey IN (${q.authors.map(() => '?').join(',')})`);
      params.push(...q.authors);
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const limit = q.limit != null ? `LIMIT ${Math.trunc(q.limit)}` : '';
    const rows = this.db.execute(
      `SELECT raw FROM events ${clause} ORDER BY created_at DESC ${limit};`,
      params,
    ).rows._array as {raw: string}[];
    return rows.map(r => JSON.parse(r.raw) as Event);
  }

  getPosts(limit?: number): Event[] {
    return this.query({kinds: [1], limit});
  }

  latestCreatedAt(kinds?: number[]): number | undefined {
    const clause = kinds?.length ? `WHERE kind IN (${kinds.map(() => '?').join(',')})` : '';
    const row = this.db.execute(
      `SELECT MAX(created_at) AS m FROM events ${clause};`,
      kinds ?? [],
    ).rows._array[0] as {m: number | null} | undefined;
    return row && row.m != null ? row.m : undefined;
  }

  size(): number {
    const row = this.db.execute('SELECT COUNT(*) AS n FROM events;').rows._array[0] as {n: number};
    return row.n;
  }

  clear(): void {
    this.db.execute('DELETE FROM events;');
    this._kindVersions.clear();
    this._globalVersion++; // signal observers that the store changed
  }
}
