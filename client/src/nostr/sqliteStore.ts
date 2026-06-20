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

  save(event: Event): boolean {
    const res = this.db.execute(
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
    return res.rowsAffected > 0;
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
  }
}
