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
 *
 * MEMORY-FIRST (perf): SQLite is the durable write-behind, but reads are served from an
 * in-memory per-kind index (the same shape InMemoryEventStore keeps). Previously every
 * query() ran a synchronous SELECT and JSON.parse'd the `raw` of EVERY matching row on
 * EVERY call — and AppRuntime.getSnapshot fires ~6+ full-bucket queries per emit (up to
 * 4/s during sync) while buildFeed fires ~9 kind queries per rebuild, so thousands of
 * redundant JSON.parse allocations/sec churned the single JS thread's GC. Now each kind's
 * bucket is SELECT'd + parsed ONCE (lazily, on first touch) and thereafter served parse-free
 * from RAM. Communities are hundreds-to-low-thousands of events, so a full mirror is cheap.
 */
import type {Event} from 'nostr-tools/pure';
import type {EventStore, FeedQuery, CacheDeleteOpts} from './store';
import {isCacheExempt} from './cacheExempt';

// ─── Bounded retention (off-boot prune) ──────────────────────────────────────────────────────────
// The durable cache was unbounded and unpruned, so cold start scaled with app age: warmKind() runs
// SELECT+JSON.parse over EVERY row of a kind on first touch, and kind-7 reactions accumulate fastest,
// so a months-old install parsed tens of thousands of rows before first paint. A one-shot prune
// (scheduled OFF the boot critical path — see scheduleRetentionPrune) trims the OLDEST rows of the
// high-volume timeline kinds down to the caps below, keeping the newest, so warmKind() stays cheap
// forever. Caps are GENEROUS BY DESIGN: this is an offline-first client, so a user must keep a deep
// local scrollback of the history they'd actually scroll to even after weeks offline.

/** Reactions (NIP-25 kind 7) accumulate fastest — one per vote — so they get the largest bucket. */
export const REACTION_RETENTION = 8000;
/** Every other prunable (non-exempt) timeline kind: posts, comments, channel/group messages, etc. */
export const TIMELINE_RETENTION = 3000;

/** Delay before the one-shot retention prune fires, so it never competes with first paint / warm. */
const PRUNE_DELAY_MS = 5000;

// The prune and the user-driven scoped cache-clear share ONE exempt predicate ({@link isCacheExempt},
// nostr/cacheExempt.ts) so "what a cache clear must never touch" can never drift between them: DMs
// (gift wraps) plus every durable/replaceable/addressable STATE event are always kept. Re-exported
// here so existing callers/tests can keep importing the retention name.
const isRetentionExempt = isCacheExempt;

/** Retention cap for a prunable kind: reactions get the larger bucket, everything else the default. */
function retentionCapFor(k: number): number {
  return k === 7 ? REACTION_RETENTION : TIMELINE_RETENTION; // kind 7 = NIP-25 reaction
}

// The minimal surface we need from the native SQLite driver.
export interface SqliteDb {
  execute(sql: string, params?: unknown[]): {rows: {_array: unknown[]}; rowsAffected: number};
  /** Release the underlying native handle. Optional — absent on the jest/in-memory adapter. */
  close?(): void;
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

  // ---------------------------------------------------------------------------
  // In-memory mirror (parse-free reads). `byKind` mirrors the durable rows; a kind's bucket is
  // populated lazily the first time it is touched (SELECT + parse once), then `_warm` marks it so
  // subsequent reads never hit SQLite. `byId` is the union of every warm bucket plus every event
  // saved this session, used by getById's fast path. `_size` tracks the durable COUNT(*) so size()
  // stays correct without re-querying (bootstrapped once, maintained incrementally on save/clear).
  // ---------------------------------------------------------------------------
  private readonly byKind = new Map<number, Map<string, Event>>();
  private readonly byId = new Map<string, Event>();
  private readonly _warm = new Set<number>();
  private _size = 0;

  // Handle for the one-shot retention prune (scheduleRetentionPrune), so close()/clear() can cancel a
  // pending run before the DB handle is released. `_closed` short-circuits a prune that fires (or is
  // mid-yield) after the store is torn down, so it never touches a released native handle.
  private _pruneTimer: ReturnType<typeof setTimeout> | undefined;
  private _closed = false;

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
    // Bootstrap the durable row count once so size() is correct even for a reopened file that
    // already holds rows. Maintained incrementally by save()/clear() thereafter.
    const row = this.db.execute('SELECT COUNT(*) AS n FROM events;').rows._array[0] as
      | {n: number}
      | undefined;
    this._size = row?.n ?? 0;
    this.scheduleRetentionPrune();
  }

  /** Insert `event` into the in-memory mirror (id-keyed Maps dedupe). */
  private index(event: Event): void {
    this.byId.set(event.id, event);
    let bucket = this.byKind.get(event.kind);
    if (!bucket) {
      bucket = new Map();
      this.byKind.set(event.kind, bucket);
    }
    bucket.set(event.id, event);
  }

  /**
   * Ensure kind `k`'s bucket is loaded from SQLite. Runs exactly one SELECT+parse per kind for the
   * store's lifetime; a warm kind is served entirely from RAM afterwards. Events saved this session
   * are already in the bucket via index(); the id-keyed Map dedupes them against the loaded rows, so
   * warming after saves neither double-counts nor loses a local write.
   */
  private warmKind(k: number): void {
    if (this._warm.has(k)) return;
    const rows = this.db.execute('SELECT raw FROM events WHERE kind = ?;', [k]).rows._array as {
      raw: string;
    }[];
    for (const r of rows) this.index(JSON.parse(r.raw) as Event);
    this._warm.add(k);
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

  /**
   * Release the native SQLCipher connection. Called on a community switch when this store is swapped
   * out (AppRuntime.swapActiveStore) so op-sqlite handles don't leak one-per-switch, and by the
   * headless background sync when its task ends. No-op when the driver doesn't expose close
   * (jest/in-memory). The in-memory mirror is dropped with the instance — nothing references it after.
   */
  close(): void {
    this._closed = true;
    if (this._pruneTimer !== undefined) {
      clearTimeout(this._pruneTimer);
      this._pruneTimer = undefined;
    }
    this.db.close?.();
  }

  /**
   * Arm the one-shot retention prune. It runs {@link PRUNE_DELAY_MS} AFTER construction — deliberately
   * OFF the boot critical path — so a long-lived cache never makes cold start scale with app age, yet
   * first paint and the initial warm never wait on it. Fire-and-forget: a cache is best-effort, so any
   * failure (e.g. the DB closed underneath it) is swallowed. `unref` (present under Node/jest) keeps
   * the pending timer from holding the process open; on-device setTimeout has no unref and the prune
   * simply fires. Tests drive pruneRetention() directly instead of waiting on this timer.
   */
  private scheduleRetentionPrune(): void {
    const timer = setTimeout(() => {
      this._pruneTimer = undefined;
      void this.pruneRetention().catch(() => {});
    }, PRUNE_DELAY_MS);
    (timer as unknown as {unref?: () => void}).unref?.();
    this._pruneTimer = timer;
  }

  /**
   * Trim the OLDEST rows of every high-volume, non-exempt timeline kind down to its retention cap
   * ({@link retentionCapFor}), keeping the newest. Exempt kinds — DMs plus all durable state, see
   * {@link isRetentionExempt} — are never touched. Runs entirely off the durable store using ids +
   * counts only (NO `raw`, NO JSON.parse), so it never pays the warm cost it exists to shrink; YIELDS
   * to the event loop between kinds so trimming a huge bucket can't jank a frame; and keeps the
   * in-memory mirror, `_size` and the per-kind version counters in lockstep so downstream feed/channel
   * caches invalidate exactly as they do on save()/remove(). Returns the number of rows pruned. Public
   * so tests can drive it deterministically (the constructor otherwise schedules it on a timer).
   */
  async pruneRetention(): Promise<number> {
    if (this._closed) return 0;
    // One cheap index-only scan for the per-kind population — no rows are materialized or parsed.
    const counts = this.db.execute('SELECT kind, COUNT(*) AS n FROM events GROUP BY kind;').rows
      ._array as {kind: number; n: number}[];
    let pruned = 0;
    for (const {kind, n} of counts) {
      if (this._closed) break;
      if (isRetentionExempt(kind)) continue;
      const cap = retentionCapFor(kind);
      if (n <= cap) continue;
      const dropped = this.pruneKind(kind, cap);
      if (dropped > 0) {
        pruned += dropped;
        // Yield between kinds so a big prune can't block a touch/frame in one synchronous burst.
        await new Promise<void>(resolve => setTimeout(resolve, 0));
      }
    }
    return pruned;
  }

  /**
   * Delete kind `k`'s rows older than the newest `cap`, then bring the RAM mirror, `_size` and the
   * per-kind version counter back in step. Selects only the doomed ids (never `raw`), and DELETEs via
   * the SAME ordered-window subquery rather than an id list — so it stays within SQLite's bound-
   * variable limit no matter how many rows are trimmed. Returns how many rows were removed.
   */
  private pruneKind(k: number, cap: number): number {
    // The oldest rows beyond the newest `cap` (LIMIT -1 = "no limit", OFFSET skips the kept newest).
    const doomed = this.db.execute(
      'SELECT id FROM events WHERE kind = ? ORDER BY created_at DESC LIMIT -1 OFFSET ?;',
      [k, cap],
    ).rows._array as {id: string}[];
    if (doomed.length === 0) return 0;
    this.db.execute(
      'DELETE FROM events WHERE kind = ? AND id IN (SELECT id FROM events WHERE kind = ? ORDER BY created_at DESC LIMIT -1 OFFSET ?);',
      [k, k, cap],
    );
    // Drop the trimmed ids from the mirror. `bucket` is present only when the kind is warm (or has
    // session saves); a cold kind's mirror never held these rows, so the deletes are no-ops there.
    const bucket = this.byKind.get(k);
    for (const {id} of doomed) {
      this.byId.delete(id);
      bucket?.delete(id);
    }
    this._size = Math.max(0, this._size - doomed.length);
    this.bumpKind(k); // invalidate downstream feed/channel caches, exactly like save()/remove()
    return doomed.length;
  }

  /**
   * User-driven scoped cache-clear (Settings → Manage data). Delete cached RECEIVED community feed
   * events matching `opts`, returning how many rows were removed.
   *
   * SAFETY: only NON-EXEMPT timeline kinds are ever touched — DMs (gift wraps), moderation reports,
   * and every durable/replaceable/addressable STATE event ({@link isCacheExempt}) are always kept,
   * exactly as the retention prune keeps them, so a "clear cache" can never delete a DM, drop a
   * channel/group definition, forget organizer config, or resurrect moderated content. Identity keys,
   * the blind-token wallet, drafts, the outbox, and joined-groups live OUTSIDE the event store, so
   * they are structurally untouchable here.
   *
   *   olderThanSeconds — only events with created_at STRICTLY less than this unix-seconds cutoff are
   *                      removed (so "older than N days" keeps everything more recent). Omit to match
   *                      any age (clear the whole non-exempt cache).
   *   kinds            — restrict deletion to these kinds (still intersected with the non-exempt set).
   *                      Omit to clear every non-exempt timeline kind.
   */
  deleteCachedEvents(opts: CacheDeleteOpts = {}): number {
    if (this._closed) return 0;
    const cutoff = opts.olderThanSeconds ?? Number.MAX_SAFE_INTEGER;
    let removed = 0;
    for (const kind of this.deletableKinds(opts.kinds)) {
      removed += this.deleteKindOlderThan(kind, cutoff);
    }
    return removed;
  }

  /** Cheap preview: how many cached deletable (non-exempt) events match `opts`. Never mutates. */
  cachedEventCount(opts: CacheDeleteOpts = {}): number {
    if (this._closed) return 0;
    const cutoff = opts.olderThanSeconds ?? Number.MAX_SAFE_INTEGER;
    let n = 0;
    for (const kind of this.deletableKinds(opts.kinds)) {
      n += (
        this.db.execute('SELECT id FROM events WHERE kind = ? AND created_at < ?;', [kind, cutoff])
          .rows._array as unknown[]
      ).length;
    }
    return n;
  }

  /**
   * The kinds a scoped clear may delete: the requested `kinds` (or every kind present in the durable
   * store when omitted), minus every exempt kind. Never returns an exempt kind, so no caller can
   * accidentally ask this store to delete a DM or a state event.
   */
  private deletableKinds(kinds?: readonly number[]): number[] {
    const present =
      kinds ??
      (this.db.execute('SELECT DISTINCT kind FROM events;').rows._array as {kind: number}[]).map(
        r => r.kind,
      );
    return present.filter(k => !isRetentionExempt(k));
  }

  /**
   * Delete kind `k`'s rows with created_at STRICTLY less than `cutoff`, then bring the RAM mirror,
   * `_size` and the per-kind version counter back in step (so downstream feed/channel caches
   * invalidate exactly as they do on save()/remove()/prune). Returns how many rows were removed.
   */
  private deleteKindOlderThan(k: number, cutoff: number): number {
    const doomed = this.db.execute('SELECT id FROM events WHERE kind = ? AND created_at < ?;', [
      k,
      cutoff,
    ]).rows._array as {id: string}[];
    if (doomed.length === 0) return 0;
    this.db.execute('DELETE FROM events WHERE kind = ? AND created_at < ?;', [k, cutoff]);
    const bucket = this.byKind.get(k);
    for (const {id} of doomed) {
      this.byId.delete(id);
      bucket?.delete(id);
    }
    this._size = Math.max(0, this._size - doomed.length);
    this.bumpKind(k);
    return doomed.length;
  }

  private insert(event: Event): void {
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
    this.insert(event);
    if (!existed) {
      this._size++;
      this.index(event); // keep the in-memory mirror in lockstep with the durable row
      this.bumpKind(event.kind); // keep feed/channel caches invalidating on new events
    }
    return !existed;
  }

  /**
   * RelayClient already performs the indexed existence check before signature verification. Since
   * that check and this synchronous call cannot interleave on JS, avoid repeating the same SELECT
   * inside save() for every first-sync event.
   */
  saveNew(event: Event): boolean {
    this.insert(event);
    this._size++;
    this.index(event);
    this.bumpKind(event.kind);
    return true;
  }

  /**
   * Delete one event by id: durable SQL DELETE + in-memory mirror removal + version bump, so upstream
   * caches invalidate exactly as they do on save(). Used to prune permanently-undecryptable gift wraps
   * that have aged past the NIP-59 backdating window (AppRuntime.pruneStaleWraps, finding #3). Returns
   * false when the id wasn't present. A cold (un-warmed) kind still deletes AND invalidates correctly:
   * the kind is resolved with a single-row SELECT before the DELETE, because versionOf() sums PER-KIND
   * counters only — a global-only bump would silently leave every versionOf-keyed cache (feed/overlay/
   * channels) serving the removed event. `_size` is kept accurate only when the row actually existed
   * (rowsAffected), so a reopened file's count never drifts.
   */
  remove(id: string): boolean {
    // Resolve the kind BEFORE deleting: from the RAM mirror when warm, else a single-row lookup.
    const cached = this.byId.get(id);
    let kind = cached?.kind;
    if (kind === undefined) {
      const row = this.db.execute('SELECT kind FROM events WHERE id = ?;', [id]).rows._array[0] as
        | {kind: number}
        | undefined;
      kind = row?.kind;
    }
    const res = this.db.execute('DELETE FROM events WHERE id = ?;', [id]);
    const removed = res.rowsAffected > 0;
    if (!removed) return false;
    this._size = Math.max(0, this._size - 1);
    this.byId.delete(id);
    if (kind !== undefined) {
      this.byKind.get(kind)?.delete(id);
      this.bumpKind(kind); // per-kind bump — the counter versionOf() actually reads
    } else {
      // Defensive: unreachable when rowsAffected > 0 (the pre-DELETE lookup must have seen the row),
      // but never let a successful delete go completely unsignalled.
      this._globalVersion++;
    }
    return true;
  }

  has(id: string): boolean {
    if (this.byId.has(id)) return true;
    return this.db.execute('SELECT 1 FROM events WHERE id = ?;', [id]).rows._array.length > 0;
  }

  getById(id: string): Event | undefined {
    // Fast path: any warmed bucket (or an event saved this session) already holds it in RAM.
    const cached = this.byId.get(id);
    if (cached) return cached;
    // Cold fall-through: getById must work for kinds not yet warmed. A single-row lookup is cheaper
    // than warming the whole containing bucket for one id.
    const row = this.db.execute('SELECT raw FROM events WHERE id = ?;', [id]).rows._array[0] as
      | {raw: string}
      | undefined;
    return row ? (JSON.parse(row.raw) as Event) : undefined;
  }

  query(q: FeedQuery): Event[] {
    let events: Event[];
    if (q.kinds?.length) {
      // Warm each requested kind once, then gather from RAM — no SELECT, no parse on the hot path.
      events = [];
      for (const kind of q.kinds) {
        this.warmKind(kind);
        const bucket = this.byKind.get(kind);
        if (bucket) {
          for (const e of bucket.values()) events.push(e);
        }
      }
    } else {
      // No kinds filter: semantics require ALL events. Warm every kind present in the durable store
      // (DISTINCT kind is a cheap index scan), then serve the union from RAM.
      const kinds = this.db.execute('SELECT DISTINCT kind FROM events;').rows._array as {
        kind: number;
      }[];
      for (const {kind} of kinds) this.warmKind(kind);
      events = [...this.byId.values()];
    }
    if (q.authors?.length) {
      // Set membership avoids an O(authors) scan per event for multi-author queries.
      const authors = q.authors.length > 3 ? new Set(q.authors) : null;
      events = events.filter(e => (authors ? authors.has(e.pubkey) : q.authors!.includes(e.pubkey)));
    }
    events.sort((a, b) => b.created_at - a.created_at); // preserve created_at DESC ordering
    if (q.limit != null) {
      events = events.slice(0, Math.trunc(q.limit));
    }
    return events;
  }

  getPosts(limit?: number): Event[] {
    return this.query({kinds: [1], limit});
  }

  latestCreatedAt(kinds?: number[]): number | undefined {
    let max: number | undefined;
    if (kinds?.length) {
      for (const kind of kinds) {
        this.warmKind(kind);
        const bucket = this.byKind.get(kind);
        if (!bucket) continue;
        for (const e of bucket.values()) {
          if (max === undefined || e.created_at > max) max = e.created_at;
        }
      }
      return max;
    }
    // No kinds filter: a single MAX() aggregate is cheaper than warming the whole store.
    const row = this.db.execute('SELECT MAX(created_at) AS m FROM events;').rows._array[0] as
      | {m: number | null}
      | undefined;
    return row && row.m != null ? row.m : undefined;
  }

  size(): number {
    return this._size;
  }

  clear(): void {
    this.db.execute('DELETE FROM events;');
    this.byKind.clear();
    this.byId.clear();
    this._warm.clear();
    this._size = 0;
    this._kindVersions.clear();
    this._globalVersion++; // signal observers that the store changed
  }
}
