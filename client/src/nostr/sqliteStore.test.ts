import type {Event} from 'nostr-tools/pure';
import {SqliteEventStore, type SqliteDb} from './sqliteStore';
import {SwappableEventStore} from './store';

/**
 * A minimal fake of the native SQLite driver — enough to exercise the store's version counters
 * (the part that broke: SqliteEventStore shipped WITHOUT versionOf/kindVersion, so the multi-
 * community SwappableEventStore's passthrough returned a constant and the feed cache never
 * invalidated on an optimistic post — posts only appeared after a reload). It tracks ids for
 * INSERT OR IGNORE dedupe and reports rowsAffected accordingly; queries are irrelevant here.
 */
class FakeSqliteDb implements SqliteDb {
  protected ids = new Set<string>();
  execute(sql: string, params: unknown[] = []): {rows: {_array: unknown[]}; rowsAffected: number} {
    // SELECT 1 FROM events WHERE id = ? — the indexed existence check save()/has() now rely on.
    if (sql.startsWith('SELECT 1 FROM events WHERE id')) {
      const id = params[0] as string;
      return {rows: {_array: this.ids.has(id) ? [{'1': 1}] : []}, rowsAffected: 0};
    }
    if (sql.includes('INSERT OR IGNORE')) {
      const id = params[0] as string;
      const isNew = !this.ids.has(id);
      if (isNew) this.ids.add(id);
      return {rows: {_array: []}, rowsAffected: this.insertRowsAffected(isNew)};
    }
    if (sql.startsWith('DELETE FROM events')) {
      this.ids.clear();
      return {rows: {_array: []}, rowsAffected: 0};
    }
    return {rows: {_array: []}, rowsAffected: 0}; // CREATE TABLE/INDEX and everything else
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

/**
 * A fake that actually STORES rows (id -> raw JSON), so getById / remove round-trip. The minimal
 * FakeSqliteDb above only tracks ids for the version-counter tests; remove() needs the real row to
 * read its kind before deleting.
 */
class StoringFakeSqliteDb implements SqliteDb {
  private rows = new Map<string, string>(); // id -> raw event JSON
  execute(sql: string, params: unknown[] = []): {rows: {_array: unknown[]}; rowsAffected: number} {
    const id = params[0] as string;
    if (sql.startsWith('SELECT 1 FROM events WHERE id')) {
      return {rows: {_array: this.rows.has(id) ? [{'1': 1}] : []}, rowsAffected: 0};
    }
    if (sql.startsWith('SELECT raw FROM events WHERE id')) {
      const raw = this.rows.get(id);
      return {rows: {_array: raw ? [{raw}] : []}, rowsAffected: 0};
    }
    if (sql.includes('INSERT OR IGNORE')) {
      if (!this.rows.has(id)) this.rows.set(id, params[7] as string); // params[7] = full event JSON
      return {rows: {_array: []}, rowsAffected: 0}; // never reports affected rows (device failure mode)
    }
    if (sql.startsWith('DELETE FROM events WHERE id')) {
      this.rows.delete(id);
      return {rows: {_array: []}, rowsAffected: 0};
    }
    return {rows: {_array: []}, rowsAffected: 0};
  }
}

const ev = (id: string, kind: number): Event => ({
  id,
  pubkey: 'p',
  created_at: 1,
  kind,
  tags: [],
  content: '',
  sig: 's',
});

describe('SqliteEventStore version counters (feed-cache invalidation)', () => {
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
      const store = new SqliteEventStore(new StoringFakeSqliteDb());
      store.save(ev('a', 1));
      const v = store.versionOf([1]);
      expect(store.remove('a')).toBe(true);
      expect(store.has('a')).toBe(false);
      expect(store.versionOf([1])).toBe(v + 1); // feed cache invalidates → cancelled post disappears
    });

    it('returns false and does not bump for an id that is not present', () => {
      const store = new SqliteEventStore(new StoringFakeSqliteDb());
      store.save(ev('a', 1));
      const v = store.versionOf([1]);
      expect(store.remove('missing')).toBe(false);
      expect(store.versionOf([1])).toBe(v);
    });

    it('bumps the REMOVED event’s own kind, not kind-1', () => {
      const store = new SqliteEventStore(new StoringFakeSqliteDb());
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
