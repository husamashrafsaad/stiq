/**
 * Outbox — delivery tracking for optimistic writes (PLAN.md §3.5, optimistic design).
 *
 * The app saves a signed event to the local cache and re-renders BEFORE the relay confirms
 * it (true optimistic UI). The Outbox tracks which of those events are still unacknowledged
 * so the UI can show a "sending…/failed" marker, and so they can be retried when Tor
 * reconnects. It mirrors the persist-then-retry pattern already used for the binding event
 * (onboarding/pendingBind.ts), but generalized to any event and keyed by id.
 *
 * Persistence is optional: with a SecureStorage the queue survives a crash/restart; without
 * one (e.g. unit tests, pre-native builds) it is purely in-memory. The queue is wiped by the
 * duress wipe along with the rest of secure storage.
 */
import type {Event} from 'nostr-tools/pure';
import type {SecureStorage} from '../keys/keystore';

export type SendStatus = 'pending' | 'failed';

interface OutboxEntry {
  event: Event;
  status: SendStatus;
}

const OUTBOX_KEY = 'stiq.outbox';

export class Outbox {
  private entries = new Map<string, OutboxEntry>();

  constructor(private readonly storage: SecureStorage | null = null) {}

  /** Rehydrate unacknowledged events persisted before a crash/restart. */
  async load(): Promise<void> {
    if (!this.storage) {
      return;
    }
    const json = await this.storage.getItem(OUTBOX_KEY);
    if (!json) {
      return;
    }
    try {
      const arr = JSON.parse(json) as OutboxEntry[];
      this.entries = new Map(arr.map(entry => [entry.event.id, entry]));
    } catch {
      // Corrupt queue — start clean rather than crash.
    }
  }

  private async persist(): Promise<void> {
    if (!this.storage) {
      return;
    }
    await this.storage.setItem(OUTBOX_KEY, JSON.stringify([...this.entries.values()]));
  }

  /** Record a freshly published event as pending acknowledgement. */
  async add(event: Event): Promise<void> {
    this.entries.set(event.id, {event, status: 'pending'});
    await this.persist();
  }

  /** Relay accepted the event — drop it from the queue. */
  async markSent(id: string): Promise<void> {
    if (this.entries.delete(id)) {
      await this.persist();
    }
  }

  /** Relay rejected, timed out, or the socket was offline — keep for retry. */
  async markFailed(id: string): Promise<void> {
    const entry = this.entries.get(id);
    if (entry && entry.status !== 'failed') {
      entry.status = 'failed';
      await this.persist();
    }
  }

  /** Events still awaiting acknowledgement (pending or failed) — to retry on reconnect. */
  unsent(): Event[] {
    return [...this.entries.values()].map(entry => entry.event);
  }

  /** Per-id status snapshot for the UI (sending/failed indicators). */
  statuses(): Map<string, SendStatus> {
    return new Map([...this.entries.entries()].map(([id, entry]) => [id, entry.status]));
  }

  has(id: string): boolean {
    return this.entries.has(id);
  }
}
