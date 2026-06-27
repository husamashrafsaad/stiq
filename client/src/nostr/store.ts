/**
 * Event cache. The app reads the feed from here, so it renders offline regardless of the
 * Tor connection. The in-memory store below is the test double and the fallback cache; the
 * persistent SQLite implementation (sqliteStore.ts) implements the same interface.
 */
import type {Event} from 'nostr-tools/pure';
import {Kind} from './events';
import type {SecureStorage} from '../keys/keystore';

export interface FeedQuery {
  kinds?: number[];
  authors?: string[];
  limit?: number;
}

export interface EventStore {
  /** Store an event. Returns false if it was already present (deduped by id). */
  save(event: Event): boolean;
  has(id: string): boolean;
  getById(id: string): Event | undefined;
  /** Matching events, newest first. */
  query(q: FeedQuery): Event[];
  /** Convenience: feed posts (kind 1), newest first. */
  getPosts(limit?: number): Event[];
  /**
   * Newest `created_at` among stored events matching `kinds` (all kinds if omitted), or
   * undefined when nothing matches. Drives the incremental-sync high-water mark: the next
   * subscription asks the relay only for events `since` this value (minus a small overlap),
   * so a warm cache replays nothing it already holds.
   */
  latestCreatedAt(kinds?: number[]): number | undefined;
  size(): number;
  /** Remove a single cached event by id (e.g. a user-cancelled optimistic write). Optional. */
  remove?(id: string): boolean;
  /** Remove every cached event (used by the duress wipe, Step 11). */
  clear(): void;
}

export class InMemoryEventStore implements EventStore {
  protected byId = new Map<string, Event>();
  /**
   * Per-kind index: kind → (id → Event). Almost every read is kind-scoped (the feed alone fires
   * ~13 kind queries per snapshot, up to ~10×/s during the relay firehose). Without this index
   * each `query` copied+sorted the ENTIRE store, so cost scaled with total cache size and the
   * giant short-lived arrays churned the GC into intermittent pauses — the felt "sometimes laggy".
   * Indexing by kind makes each query touch only its kind's events (most kinds hold a handful).
   */
  private byKind = new Map<number, Map<string, Event>>();

  /** Add an event to the per-kind index. Protected so subclasses loading a cache can reuse it. */
  protected index(event: Event): void {
    let bucket = this.byKind.get(event.kind);
    if (!bucket) {
      bucket = new Map();
      this.byKind.set(event.kind, bucket);
    }
    bucket.set(event.id, event);
  }

  private deindex(event: Event): void {
    const bucket = this.byKind.get(event.kind);
    if (bucket) {
      bucket.delete(event.id);
      if (bucket.size === 0) this.byKind.delete(event.kind);
    }
  }

  save(event: Event): boolean {
    if (this.byId.has(event.id)) {
      return false;
    }
    this.byId.set(event.id, event);
    this.index(event);
    return true;
  }

  has(id: string): boolean {
    return this.byId.has(id);
  }

  getById(id: string): Event | undefined {
    return this.byId.get(id);
  }

  remove(id: string): boolean {
    const event = this.byId.get(id);
    if (!event) return false;
    this.byId.delete(id);
    this.deindex(event);
    return true;
  }

  query(q: FeedQuery): Event[] {
    let events: Event[];
    if (q.kinds) {
      // Gather only the requested kinds' buckets instead of scanning the whole store.
      events = [];
      for (const kind of q.kinds) {
        const bucket = this.byKind.get(kind);
        if (bucket) {
          for (const e of bucket.values()) events.push(e);
        }
      }
    } else {
      events = [...this.byId.values()];
    }
    if (q.authors) {
      // Set membership avoids an O(authors) scan per event for multi-author queries.
      const authors = q.authors.length > 3 ? new Set(q.authors) : null;
      events = events.filter(e => (authors ? authors.has(e.pubkey) : q.authors!.includes(e.pubkey)));
    }
    events.sort((a, b) => b.created_at - a.created_at);
    if (q.limit != null) {
      events = events.slice(0, q.limit);
    }
    return events;
  }

  getPosts(limit?: number): Event[] {
    return this.query({kinds: [Kind.Post], limit});
  }

  latestCreatedAt(kinds?: number[]): number | undefined {
    let max: number | undefined;
    for (const event of this.byId.values()) {
      if (kinds && !kinds.includes(event.kind)) {
        continue;
      }
      if (max === undefined || event.created_at > max) {
        max = event.created_at;
      }
    }
    return max;
  }

  size(): number {
    return this.byId.size;
  }

  clear(): void {
    this.byId.clear();
    this.byKind.clear();
  }
}

/** Secure-storage key holding the JSON-serialized event cache. */
const EVENTS_CACHE_ITEM = 'stiq.events.cache';
/** Cap the persisted blob: keep the newest N events so the file can't grow without bound. */
const MAX_PERSISTED_EVENTS = 2000;
/** Coalesce a burst of incoming events into one write. */
const FLUSH_DEBOUNCE_MS = 1500;

/**
 * Persistent event cache backed by the hardware-encrypted SecureStorage (one AES-256-GCM
 * file). Used when the SQLCipher/op-sqlite store isn't available so the feed still survives an
 * app restart instead of living only in RAM. Reads are in-memory (fast); writes are debounced
 * and capped. Encrypted at rest by the Keystore master key, so a seized device can't read it.
 */
export class PersistentEventStore extends InMemoryEventStore {
  private flushTimer?: ReturnType<typeof setTimeout>;

  private constructor(private readonly storage: SecureStorage) {
    super();
  }

  /** Load any previously persisted events, then return a ready store. Never throws. */
  static async create(storage: SecureStorage): Promise<PersistentEventStore> {
    const store = new PersistentEventStore(storage);
    try {
      const raw = await storage.getItem(EVENTS_CACHE_ITEM);
      if (raw) {
        const arr = JSON.parse(raw) as unknown;
        if (Array.isArray(arr)) {
          for (const e of arr) {
            if (e && typeof (e as Event).id === 'string') {
              store.byId.set((e as Event).id, e as Event);
              store.index(e as Event); // keep the per-kind index consistent with the loaded cache
            }
          }
        }
      }
    } catch {
      // corrupt/absent cache — start empty
    }
    return store;
  }

  override save(event: Event): boolean {
    const added = super.save(event);
    if (added) {
      this.scheduleFlush();
    }
    return added;
  }

  override remove(id: string): boolean {
    const removed = super.remove(id);
    if (removed) this.scheduleFlush();
    return removed;
  }

  override clear(): void {
    super.clear();
    if (this.flushTimer !== undefined) {
      clearTimeout(this.flushTimer);
      this.flushTimer = undefined;
    }
    void this.storage.removeItem(EVENTS_CACHE_ITEM).catch(() => undefined);
  }

  private scheduleFlush(): void {
    if (this.flushTimer !== undefined) {
      return; // a flush is already pending; it will capture this event too
    }
    this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined;
      void this.flush();
    }, FLUSH_DEBOUNCE_MS);
  }

  private async flush(): Promise<void> {
    try {
      const newest = this.query({limit: MAX_PERSISTED_EVENTS});
      await this.storage.setItem(EVENTS_CACHE_ITEM, JSON.stringify(newest));
    } catch {
      // best effort — the in-memory copy is still served this session
    }
  }
}
