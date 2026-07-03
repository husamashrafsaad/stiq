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
  private ids = new Set<string>();
  execute(sql: string, params: unknown[] = []): {rows: {_array: unknown[]}; rowsAffected: number} {
    if (sql.includes('INSERT OR IGNORE')) {
      const id = params[0] as string;
      const isNew = !this.ids.has(id);
      if (isNew) this.ids.add(id);
      return {rows: {_array: []}, rowsAffected: isNew ? 1 : 0};
    }
    if (sql.startsWith('DELETE FROM events')) {
      this.ids.clear();
      return {rows: {_array: []}, rowsAffected: 0};
    }
    return {rows: {_array: []}, rowsAffected: 0}; // CREATE TABLE/INDEX and everything else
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

  it('signals a change on clear()', () => {
    const store = new SqliteEventStore(new FakeSqliteDb());
    store.save(ev('a', 1));
    const g = store.version();
    store.clear();
    expect(store.version()).toBeGreaterThan(g);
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
