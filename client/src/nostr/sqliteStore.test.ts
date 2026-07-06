import type {Event} from 'nostr-tools/pure';
import {SqliteEventStore, type SqliteDb} from './sqliteStore';
import {SwappableEventStore} from './store';

/**
 * A minimal fake of the native SQLite driver. It stores whole events keyed by id so it can answer
 * the store's real queries (SELECT raw ... WHERE kind = ?, SELECT COUNT(*), SELECT DISTINCT kind,
 * SELECT MAX(created_at), SELECT 1 ... WHERE id = ?) — enough to exercise the memory-first mirror:
 * the store must SELECT a kind's bucket exactly once (then serve from RAM), keep version counters
 * correct on dedupe, and expose close(). It logs every SQL statement so tests can assert on the
 * execute call pattern (e.g. that a warm bucket triggers no further SELECT).
 */
class FakeSqliteDb implements SqliteDb {
  private rows = new Map<string, Event>();
  /** Every SQL string passed to execute(), oldest first. Tests assert on this. */
  readonly log: string[] = [];
  closed = false;

  execute(sql: string, params: unknown[] = []): {rows: {_array: unknown[]}; rowsAffected: number} {
    this.log.push(sql);
    const none = {rows: {_array: [] as unknown[]}, rowsAffected: 0};

    if (sql.includes('INSERT OR IGNORE')) {
      const id = params[0] as string;
      const isNew = !this.rows.has(id);
      // Store the row even when the fake reports rowsAffected 0 (the device failure mode): the store's
      // has()-based dedupe must still see it. insertRowsAffected lets a subclass simulate a driver that
      // never reports affected rows for an INSERT.
      if (isNew) this.rows.set(id, JSON.parse(params[7] as string) as Event); // params[7] = raw event JSON
      return {rows: {_array: []}, rowsAffected: this.insertRowsAffected(isNew)};
    }
    if (sql.startsWith('DELETE FROM events WHERE id')) {
      const removed = this.rows.delete(params[0] as string);
      return {rows: {_array: []}, rowsAffected: removed ? 1 : 0};
    }
    if (sql.startsWith('DELETE FROM events')) {
      this.rows.clear();
      return none;
    }
    if (sql.includes('COUNT(*)')) {
      return {rows: {_array: [{n: this.rows.size}]}, rowsAffected: 0};
    }
    if (sql.includes('DISTINCT kind')) {
      const kinds = [...new Set([...this.rows.values()].map(e => e.kind))];
      return {rows: {_array: kinds.map(kind => ({kind}))}, rowsAffected: 0};
    }
    if (sql.includes('MAX(created_at)')) {
      const vals = [...this.rows.values()].map(e => e.created_at);
      return {rows: {_array: [{m: vals.length ? Math.max(...vals) : null}]}, rowsAffected: 0};
    }
    if (sql.includes('SELECT 1 FROM events WHERE id')) {
      return {rows: {_array: this.rows.has(params[0] as string) ? [{}] : []}, rowsAffected: 0};
    }
    if (sql.includes('SELECT kind FROM events WHERE id')) {
      const e = this.rows.get(params[0] as string);
      return {rows: {_array: e ? [{kind: e.kind}] : []}, rowsAffected: 0};
    }
    if (sql.includes('WHERE id = ?')) {
      const e = this.rows.get(params[0] as string);
      return {rows: {_array: e ? [{raw: JSON.stringify(e)}] : []}, rowsAffected: 0};
    }
    if (sql.includes('WHERE kind = ?')) {
      const kind = params[0] as number;
      const matches = [...this.rows.values()].filter(e => e.kind === kind);
      return {rows: {_array: matches.map(e => ({raw: JSON.stringify(e)}))}, rowsAffected: 0};
    }
    return none; // CREATE TABLE/INDEX and everything else
  }

  close(): void {
    this.closed = true;
  }

  /** SELECT statements that read a kind's bucket, i.e. the parse-heavy path memory-first eliminates. */
  bucketSelects(): number {
    return this.log.filter(s => s.includes('WHERE kind = ?')).length;
  }
  /** rowsAffected a faithful driver reports for an INSERT OR IGNORE (1 new / 0 dup). Overridable. */
  protected insertRowsAffected(isNew: boolean): number {
    return isNew ? 1 : 0;
  }
}

/**
 * A driver that ALWAYS reports rowsAffected: 0 for an INSERT — the on-device failure mode that
 * killed optimistic UI globally. Before the fix, save() gated its version bump on rowsAffected > 0,
 * so a driver like this (op-sqlite executeSync under SQLCipher, or the adapter's `?? 0` fallback
 * when the field is missing) meant NO bump → versionOf(FEED_KINDS) never moved → the feed cache
 * kept serving a stale reference → the new post/vote rendered only after a full reload. The store
 * must now decide "new row" from an indexed PK existence check, independent of what the driver says.
 */
class RowsAffectedZeroSqliteDb extends FakeSqliteDb {
  protected override insertRowsAffected(): number {
    return 0; // pretend the driver never reports affected rows for inserts
  }
}

const ev = (id: string, kind: number, created_at = 1): Event => ({
  id,
  pubkey: 'p',
  created_at,
  kind,
  tags: [],
  content: '',
  sig: 's',
});

describe('SqliteEventStore version counters (feed-cache invalidation)', () => {
  it('saveNew skips the duplicate SELECT after RelayClient already checked has()', () => {
    const db = new FakeSqliteDb();
    const store = new SqliteEventStore(db);
    db.log.length = 0; // ignore schema/count bootstrap

    expect(store.saveNew(ev('known-new', 1))).toBe(true);
    expect(db.log.filter(sql => sql.includes('SELECT 1 FROM events WHERE id'))).toHaveLength(0);
    expect(db.log.filter(sql => sql.includes('INSERT OR IGNORE'))).toHaveLength(1);
    expect(store.getById('known-new')).toEqual(ev('known-new', 1));
  });

  it('bumps versionOf on a new save so upstream caches recompute', () => {
    const store = new SqliteEventStore(new FakeSqliteDb());
    const v0 = store.versionOf([1]);
    expect(store.save(ev('a', 1))).toBe(true);
    expect(store.versionOf([1])).toBe(v0 + 1); // a new kind-1 event advances the kind-1 counter
    expect(store.version()).toBeGreaterThan(0);
  });

  it('does NOT bump when a duplicate id is ignored (rowsAffected 0)', () => {
    const store = new SqliteEventStore(new FakeSqliteDb());
    store.save(ev('a', 1));
    const v = store.versionOf([1]);
    expect(store.save(ev('a', 1))).toBe(false); // INSERT OR IGNORE dedupe
    expect(store.versionOf([1])).toBe(v); // unchanged — nothing was added
  });

  it('tracks counters per kind so an unrelated write does not invalidate the feed', () => {
    const store = new SqliteEventStore(new FakeSqliteDb());
    store.save(ev('a', 1));
    const feedV = store.versionOf([1]);
    store.save(ev('b', 7)); // a reaction — different kind
    expect(store.versionOf([1])).toBe(feedV); // kind-1 (feed) view is unchanged
    expect(store.kindVersion(7)).toBe(1);
    expect(store.versionOf([1, 7])).toBe(feedV + 1); // combined view sees the reaction
  });

  // The on-device regression: op-sqlite's executeSync returned rowsAffected 0 (or the adapter's
  // `?? 0` fell back) for the INSERT, so the old `rowsAffected > 0` bump gate never fired and
  // optimistic UI died EVERYWHERE. save() must now bump from an indexed PK check, not the driver's
  // report, so it's correct even against a driver that never reports affected rows for inserts.
  describe('with a driver that reports rowsAffected: 0 for INSERTs (the device failure mode)', () => {
    it('STILL bumps versionOf and returns true for a genuinely new id', () => {
      const store = new SqliteEventStore(new RowsAffectedZeroSqliteDb());
      const v0 = store.versionOf([1]);
      expect(store.save(ev('a', 1))).toBe(true); // new id → optimistic insert
      expect(store.versionOf([1])).toBe(v0 + 1); // feed cache key MOVES → feed rebuilds
      expect(store.version()).toBeGreaterThan(0);
    });

    it('STILL returns false and does NOT bump for a duplicate id', () => {
      const store = new SqliteEventStore(new RowsAffectedZeroSqliteDb());
      store.save(ev('a', 1));
      const v = store.versionOf([1]);
      expect(store.save(ev('a', 1))).toBe(false); // dedupe by PK existence, not rowsAffected
      expect(store.versionOf([1])).toBe(v); // no cache thrash on a relay echo of our own event
    });

    it('drives optimistic feed invalidation end to end through SwappableEventStore', () => {
      const wrap = new SwappableEventStore(new SqliteEventStore(new RowsAffectedZeroSqliteDb()));
      const v0 = wrap.versionOf([1]);
      expect(wrap.save(ev('a', 1))).toBe(true);
      expect(wrap.versionOf([1])).toBeGreaterThan(v0); // AppRuntime._cachedBuildFeed would rebuild
    });
  });

  it('signals a change on clear()', () => {
    const store = new SqliteEventStore(new FakeSqliteDb());
    store.save(ev('a', 1));
    const g = store.version();
    store.clear();
    expect(store.version()).toBeGreaterThan(g);
  });

  // remove() lets cancelSend drop a user-cancelled optimistic write from the on-device cache. Before
  // this, SqliteEventStore had NO remove, so SwappableEventStore.remove()->inner.remove?.() was a
  // no-op: a cancelled post lingered in the encrypted DB and on the feed until a reload.
  describe('remove() (cancelSend on the sqlite store)', () => {
    it('deletes the row and bumps the kind version so the feed drops it', () => {
      const store = new SqliteEventStore(new FakeSqliteDb());
      store.save(ev('a', 1));
      const v = store.versionOf([1]);
      expect(store.remove('a')).toBe(true);
      expect(store.has('a')).toBe(false);
      expect(store.versionOf([1])).toBe(v + 1); // feed cache invalidates → cancelled post disappears
    });

    it('returns false and does not bump for an id that is not present', () => {
      const store = new SqliteEventStore(new FakeSqliteDb());
      store.save(ev('a', 1));
      const v = store.versionOf([1]);
      expect(store.remove('missing')).toBe(false);
      expect(store.versionOf([1])).toBe(v);
    });

    it('bumps the REMOVED event’s own kind, not kind-1', () => {
      const store = new SqliteEventStore(new FakeSqliteDb());
      store.save(ev('r', 7)); // a reaction
      const feedV = store.versionOf([1]);
      expect(store.remove('r')).toBe(true);
      expect(store.kindVersion(7)).toBe(2); // save + remove both bumped kind 7
      expect(store.versionOf([1])).toBe(feedV); // kind-1 feed view untouched
    });
  });

  // The on-device wiring: makeStore wraps the sqlite store in SwappableEventStore, and
  // AppRuntime._cachedBuildFeed keys on wrap.versionOf(FEED_KINDS). This is the composition
  // that regressed — the wrapper's passthrough returned a constant when the inner had no
  // versionOf — so pin it end to end.
  it('advances versionOf through SwappableEventStore with a sqlite inner', () => {
    const wrap = new SwappableEventStore(new SqliteEventStore(new FakeSqliteDb()));
    const v0 = wrap.versionOf([1]);
    expect(wrap.save(ev('a', 1))).toBe(true);
    expect(wrap.versionOf([1])).toBeGreaterThan(v0); // feed cache key moves → feed rebuilds
    const v1 = wrap.versionOf([1]);
    expect(wrap.save(ev('a', 1))).toBe(false); // duplicate is ignored…
    expect(wrap.versionOf([1])).toBe(v1); // …and does not thrash the cache
  });
});

describe('SqliteEventStore memory-first mirror', () => {
  it('warms a kind bucket with ONE SELECT, then serves further queries from RAM', () => {
    const db = new FakeSqliteDb();
    const store = new SqliteEventStore(db);
    store.save(ev('a', 1));
    store.save(ev('b', 1));
    const before = db.bucketSelects();
    // First kind-1 query warms the bucket via exactly one SELECT (a save populates the RAM bucket but
    // can't MARK the kind warm — older durable rows may exist — so the first read still loads once).
    store.query({kinds: [1]});
    expect(db.bucketSelects()).toBe(before + 1);
    const afterWarm = db.bucketSelects();
    // Every subsequent read is served from RAM: no more bucket SELECTs.
    store.query({kinds: [1]});
    store.query({kinds: [1]});
    store.getPosts();
    expect(db.bucketSelects()).toBe(afterWarm);
  });

  it('warms from durable rows a query has never touched (cold reopen)', () => {
    // Pre-populate the DB, then hand it to a FRESH store (simulates reopening the file).
    const db = new FakeSqliteDb();
    const seed = new SqliteEventStore(db);
    seed.save(ev('a', 1));
    seed.save(ev('b', 1));

    const store = new SqliteEventStore(db); // cold: nothing warmed yet
    const before = db.bucketSelects();
    const first = store.query({kinds: [1]});
    expect(first.map(e => e.id).sort()).toEqual(['a', 'b']); // read straight from the durable file
    expect(db.bucketSelects()).toBe(before + 1); // exactly one warming SELECT
    store.query({kinds: [1]});
    expect(db.bucketSelects()).toBe(before + 1); // and never again
  });

  it('preserves created_at DESC ordering and limit', () => {
    const store = new SqliteEventStore(new FakeSqliteDb());
    store.save(ev('old', 1, 10));
    store.save(ev('new', 1, 30));
    store.save(ev('mid', 1, 20));
    expect(store.query({kinds: [1]}).map(e => e.id)).toEqual(['new', 'mid', 'old']);
    expect(store.query({kinds: [1], limit: 2}).map(e => e.id)).toEqual(['new', 'mid']);
  });

  it('filters by author', () => {
    const store = new SqliteEventStore(new FakeSqliteDb());
    const mine = {...ev('a', 1), pubkey: 'me'};
    const theirs = {...ev('b', 1), pubkey: 'you'};
    store.save(mine);
    store.save(theirs);
    expect(store.query({kinds: [1], authors: ['me']}).map(e => e.id)).toEqual(['a']);
  });

  it('makes a save visible in the next query without a re-parse', () => {
    const db = new FakeSqliteDb();
    const store = new SqliteEventStore(db);
    store.query({kinds: [1]}); // warm the (empty) bucket
    const afterWarm = db.bucketSelects();
    store.save(ev('a', 1)); // lands in the warm bucket directly
    expect(store.query({kinds: [1]}).map(e => e.id)).toEqual(['a']);
    expect(db.bucketSelects()).toBe(afterWarm); // no re-SELECT — served from the mirror
  });

  it('getById works cold (kind never warmed) and warm', () => {
    const db = new FakeSqliteDb();
    const seed = new SqliteEventStore(db);
    seed.save(ev('a', 1));

    const store = new SqliteEventStore(db); // fresh, nothing warmed
    expect(store.getById('a')?.id).toBe('a'); // cold single-row fall-through
    expect(store.getById('missing')).toBeUndefined();

    store.save(ev('b', 1)); // now 'b' is in RAM
    expect(store.getById('b')?.id).toBe('b'); // warm fast path
  });

  it('keeps size() correct across save, dedupe, reopen and clear', () => {
    const db = new FakeSqliteDb();
    const store = new SqliteEventStore(db);
    expect(store.size()).toBe(0);
    store.save(ev('a', 1));
    store.save(ev('b', 7));
    expect(store.size()).toBe(2);
    store.save(ev('a', 1)); // duplicate → no growth
    expect(store.size()).toBe(2);

    const reopened = new SqliteEventStore(db); // bootstraps COUNT(*) from the durable file
    expect(reopened.size()).toBe(2);

    store.clear();
    expect(store.size()).toBe(0);
  });

  it('latestCreatedAt uses warmed buckets and stays warm', () => {
    const db = new FakeSqliteDb();
    const store = new SqliteEventStore(db);
    store.save(ev('a', 1, 100));
    store.save(ev('b', 1, 200));
    store.save(ev('c', 7, 500));
    expect(store.latestCreatedAt([1])).toBe(200);
    expect(store.latestCreatedAt([1, 7])).toBe(500);
    expect(store.latestCreatedAt()).toBe(500); // no-kinds path → MAX() aggregate over all
  });

  it('clear() resets the in-memory mirror as well as the durable table', () => {
    const store = new SqliteEventStore(new FakeSqliteDb());
    store.save(ev('a', 1));
    expect(store.query({kinds: [1]})).toHaveLength(1);
    store.clear();
    expect(store.query({kinds: [1]})).toHaveLength(0);
    expect(store.getById('a')).toBeUndefined();
  });

  it('close() releases the native handle', () => {
    const db = new FakeSqliteDb();
    const store = new SqliteEventStore(db);
    expect(db.closed).toBe(false);
    store.close();
    expect(db.closed).toBe(true);
  });
});

describe('SqliteEventStore.remove (gift-wrap pruning, finding #3)', () => {
  it('removes a WARM event: durable row + RAM mirror gone, versionOf bumps, size shrinks', () => {
    const db = new FakeSqliteDb();
    const store = new SqliteEventStore(db);
    store.save(ev('a', 1059));
    store.save(ev('b', 1059));
    store.query({kinds: [1059]}); // warm the bucket so 'a' is in the RAM mirror
    const v = store.versionOf([1059]);

    expect(store.remove('a')).toBe(true);
    expect(store.versionOf([1059])).toBe(v + 1); // per-kind counter moved → caches recompute
    expect(store.has('a')).toBe(false);
    expect(store.getById('a')).toBeUndefined();
    expect(store.query({kinds: [1059]}).map(e => e.id)).toEqual(['b']); // mirror updated, no re-SELECT
    expect(store.size()).toBe(1);
  });

  it('removes a COLD event (kind never warmed): resolves the kind first so versionOf STILL bumps', () => {
    // Seed the durable file, then reopen with a FRESH store that has warmed nothing — the event is
    // only on disk, not in the RAM mirror. remove() must look the kind up before deleting, because
    // versionOf() sums per-kind counters ONLY: a global-only bump would leave every versionOf-keyed
    // cache (feed/overlay/channels) serving the removed event forever.
    const db = new FakeSqliteDb();
    const seed = new SqliteEventStore(db);
    seed.save(ev('a', 1059));

    const store = new SqliteEventStore(db); // cold: byId/byKind empty, nothing warmed
    const v = store.versionOf([1059]);

    expect(store.remove('a')).toBe(true);
    expect(store.versionOf([1059])).toBe(v + 1); // the cold path still bumps the PER-KIND counter
    expect(store.has('a')).toBe(false);
    expect(store.query({kinds: [1059]})).toEqual([]); // a later warm doesn't resurrect it
    expect(store.size()).toBe(0);
  });

  it('returns false (and bumps nothing) for a missing id', () => {
    const store = new SqliteEventStore(new FakeSqliteDb());
    store.save(ev('a', 1059));
    const v = store.versionOf([1059]);
    const g = store.version();
    expect(store.remove('nope')).toBe(false);
    expect(store.versionOf([1059])).toBe(v);
    expect(store.version()).toBe(g);
    expect(store.size()).toBe(1);
  });

  it('propagates through SwappableEventStore so wrapped versionOf advances on remove', () => {
    const wrap = new SwappableEventStore(new SqliteEventStore(new FakeSqliteDb()));
    wrap.save(ev('a', 1059));
    const v = wrap.versionOf([1059]);
    expect(wrap.remove('a')).toBe(true);
    expect(wrap.versionOf([1059])).toBeGreaterThan(v); // the on-device composition invalidates too
  });
});
