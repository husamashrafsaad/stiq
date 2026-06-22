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

  save(event: Event): boolean {
    if (this.byId.has(event.id)) {
      return false;
    }
    this.byId.set(event.id, event);
    return true;
  }

  has(id: string): boolean {
    return this.byId.has(id);
  }

  getById(id: string): Event | undefined {
    return this.byId.get(id);
  }

  remove(id: string): boolean {
    return this.byId.delete(id);
  }

  query(q: FeedQuery): Event[] {
    let events = [...this.byId.values()];
    if (q.kinds) {
      events = events.filter(e => q.kinds!.includes(e.kind));
    }
    if (q.authors) {
      events = events.filter(e => q.authors!.includes(e.pubkey));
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
