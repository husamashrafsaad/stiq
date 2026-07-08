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
import {LEGACY_OUTBOX, outboxKey} from '../app/workspaceKeys';

/**
 * Delivery lifecycle for an optimistic write, surfaced as a progress ring:
 *  - 'sending'   the event is signed and in flight to the relay over Tor (ring ~2/5)
 *  - 'accepted'  the relay returned OK (ring ~4/5)
 *  - 'confirmed' the event was echoed back to us via subscription — fully delivered (ring 5/5)
 *  - 'failed'    the relay rejected it or the publish timed out (red; retry/cancel)
 *
 * Confirmed entries are removed shortly after (the ring fills then disappears). Everything
 * except 'confirmed' is retried when Tor reconnects.
 */
export type SendStatus = 'sending' | 'accepted' | 'confirmed' | 'failed';

interface OutboxEntry {
  event: Event;
  status: SendStatus;
}

export class Outbox {
  private entries = new Map<string, OutboxEntry>();
  /** Storage key — per ACCOUNT (identity slot): the queued events are signed by this slot's npub, so
   *  a sibling account in the same community must never adopt and republish them. */
  private key: string;

  constructor(private readonly storage: SecureStorage | null = null, slotId?: string) {
    this.key = slotId ? outboxKey(slotId) : LEGACY_OUTBOX;
  }

  /**
   * Re-point at a different account (identity slot) and reload its persisted queue (community/account
   * switch). The outbox is identity-scoped — a pending send was signed by one slot's npub — so
   * switching swaps the whole queue. In-memory entries are dropped before the new one loads.
   */
  async reload(slotId?: string): Promise<void> {
    this.entries = new Map();
    this.key = slotId ? outboxKey(slotId) : LEGACY_OUTBOX;
    await this.load();
  }

  /** Rehydrate unacknowledged events persisted before a crash/restart. */
  async load(): Promise<void> {
    if (!this.storage) {
      return;
    }
    try {
      const json = await this.storage.getItem(this.key);
      if (!json) {
        return;
      }
      const arr = JSON.parse(json) as OutboxEntry[];
      this.entries = new Map(arr.map(entry => [entry.event.id, entry]));
    } catch {
      // A missing, corrupt, or unreadable queue must never break startup — start clean. The
      // encrypted blob can fail to decrypt (e.g. a partial write), and getItem rejects then;
      // swallowing it here also keeps the rest of init() (display names, gradients, …) running.
    }
  }

  private async persist(): Promise<void> {
    if (!this.storage) {
      return;
    }
    await this.storage.setItem(this.key, JSON.stringify([...this.entries.values()]));
  }

  /** Record a freshly published event as in-flight (2/5). */
  async add(event: Event): Promise<void> {
    this.entries.set(event.id, {event, status: 'sending'});
    await this.persist();
  }

  private async setStatus(id: string, status: SendStatus): Promise<void> {
    const entry = this.entries.get(id);
    if (entry && entry.status !== status) {
      entry.status = status;
      await this.persist();
    }
  }

  /**
   * Re-queue an entry as still in flight. Used when a publish attempt finds the relay offline
   * (Tor not connected yet / connection dropped): the write isn't a failure, it's waiting for a
   * relay, so it keeps the quiet "sending" indicator and is retried on the next reconnect.
   */
  async markSending(id: string): Promise<void> {
    await this.setStatus(id, 'sending');
  }

  /** Relay returned OK (4/5) — keep the entry until the event is echoed back to us. */
  async markAccepted(id: string): Promise<void> {
    await this.setStatus(id, 'accepted');
  }

  /** The event was echoed back via subscription (5/5) — fully delivered. */
  async markConfirmed(id: string): Promise<void> {
    await this.setStatus(id, 'confirmed');
  }

  /** Relay rejected, timed out, or the socket was offline — keep for retry. */
  async markFailed(id: string): Promise<void> {
    await this.setStatus(id, 'failed');
  }

  /** Drop an entry entirely (confirmed cleanup, or a user-cancelled send). */
  async remove(id: string): Promise<void> {
    if (this.entries.delete(id)) {
      await this.persist();
    }
  }

  /** Events still needing delivery (everything but confirmed) — to retry on reconnect. */
  unsent(): Event[] {
    return [...this.entries.values()]
      .filter(entry => entry.status !== 'confirmed')
      .map(entry => entry.event);
  }

  /** Per-id status snapshot for the UI (sending/failed indicators). */
  statuses(): Map<string, SendStatus> {
    return new Map([...this.entries.entries()].map(([id, entry]) => [id, entry.status]));
  }

  has(id: string): boolean {
    return this.entries.has(id);
  }
}
