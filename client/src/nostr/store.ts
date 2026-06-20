/**
 * Event cache. The app reads the feed from here, so it renders offline regardless of the
 * Tor connection. The in-memory store below is the test double and the fallback cache; the
 * persistent SQLite implementation (sqliteStore.ts) implements the same interface.
 */
import type {Event} from 'nostr-tools/pure';
import {Kind} from './events';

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
  /** Remove every cached event (used by the duress wipe, Step 11). */
  clear(): void;
}

export class InMemoryEventStore implements EventStore {
  private byId = new Map<string, Event>();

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
