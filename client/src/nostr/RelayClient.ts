/**
 * RelayClient — subscribes to the relay over Tor, validates and caches events, and serves
 * the feed from cache (PLAN.md Step 5).
 *
 * Pipeline for each incoming event: kind filter -> signature verify -> dedupe -> store ->
 * notify. Invalid signatures are dropped (defense in depth; the relay verifies too). The
 * socket is injected, so this class never knows about Tor directly — but the production
 * factory only builds Tor-routed sockets (see torSocket.ts).
 */
import {verifyEvent, type Event} from 'nostr-tools/pure';
import {SUBSCRIBED_KINDS} from './events';
import {
  parseRelayMessage,
  reqMessage,
  closeMessage,
  eventMessage,
  type ReqFilter,
} from './protocol';
import type {RelaySocket} from './socket';
import type {EventStore} from './store';

export interface RelayClientOptions {
  subId?: string;
  kinds?: number[];
  /** Override for tests; defaults to real NIP-01 signature verification. */
  verify?: (event: Event) => boolean;
  limit?: number;
  /** Publish acknowledgement timeout (ms). */
  publishTimeoutMs?: number;
}

/** Relay response to a published event (the OK frame). */
export interface PublishResult {
  accepted: boolean;
  message: string;
}

const DEFAULT_PUBLISH_TIMEOUT_MS = 15_000;

export class RelayClient {
  private readonly subId: string;
  private readonly kinds: number[];
  private readonly verify: (event: Event) => boolean;
  private readonly limit?: number;
  private readonly eventListeners = new Set<(event: Event) => void>();
  private readonly syncListeners = new Set<() => void>();
  private readonly pendingPublishes = new Map<string, (result: PublishResult) => void>();
  private readonly publishTimeoutMs: number;
  private synced = false;

  constructor(
    private readonly socket: RelaySocket,
    private readonly store: EventStore,
    options: RelayClientOptions = {},
  ) {
    this.subId = options.subId ?? 'feed';
    this.kinds = options.kinds ?? SUBSCRIBED_KINDS;
    this.verify = options.verify ?? verifyEvent;
    this.limit = options.limit;
    this.publishTimeoutMs = options.publishTimeoutMs ?? DEFAULT_PUBLISH_TIMEOUT_MS;
    this.socket.onOpen(() => this.sendSubscribe());
    this.socket.onMessage(data => this.handleMessage(data));
  }

  /**
   * Publish an event to the relay and resolve with its OK frame. Goes through the same
   * injected socket as everything else — in production that socket is Tor-routed
   * (torSocket.ts), so posts are published over Tor. On acceptance the event is also
   * cached locally so the feed updates immediately.
   */
  publish(event: Event): Promise<PublishResult> {
    return new Promise<PublishResult>(resolve => {
      const timer = setTimeout(() => {
        this.pendingPublishes.delete(event.id);
        resolve({accepted: false, message: 'timeout'});
      }, this.publishTimeoutMs);

      this.pendingPublishes.set(event.id, result => {
        clearTimeout(timer);
        if (result.accepted) {
          this.ingest(event); // optimistic local cache update
        }
        resolve(result);
      });
      this.socket.send(eventMessage(event));
    });
  }

  private sendSubscribe(): void {
    const filter: ReqFilter = {kinds: this.kinds};
    if (this.limit != null) {
      filter.limit = this.limit;
    }
    this.socket.send(reqMessage(this.subId, [filter]));
  }

  private handleMessage(data: string): void {
    const msg = parseRelayMessage(data);
    if (msg.type === 'EVENT' && msg.subId === this.subId) {
      this.ingest(msg.event);
    } else if (msg.type === 'EOSE' && msg.subId === this.subId) {
      this.synced = true;
      for (const listener of this.syncListeners) {
        listener();
      }
    } else if (msg.type === 'OK') {
      const pending = this.pendingPublishes.get(msg.id);
      if (pending) {
        this.pendingPublishes.delete(msg.id);
        pending({accepted: msg.accepted, message: msg.message});
      }
    }
  }

  /** Validate, dedupe, store, and notify. Returns true when newly stored. */
  ingest(event: Event): boolean {
    if (!this.kinds.includes(event.kind)) {
      return false;
    }
    if (!this.verify(event)) {
      return false;
    }
    if (!this.store.save(event)) {
      return false; // duplicate
    }
    for (const listener of this.eventListeners) {
      listener(event);
    }
    return true;
  }

  onEvent(cb: (event: Event) => void): () => void {
    this.eventListeners.add(cb);
    return () => this.eventListeners.delete(cb);
  }

  /** Fires when the relay signals end-of-stored-events (initial sync complete). */
  onSynced(cb: () => void): () => void {
    this.syncListeners.add(cb);
    return () => this.syncListeners.delete(cb);
  }

  isSynced(): boolean {
    return this.synced;
  }

  /** The feed served from cache — works offline, independent of the connection. */
  cachedPosts(limit?: number): Event[] {
    return this.store.getPosts(limit ?? this.limit);
  }

  unsubscribe(): void {
    this.socket.send(closeMessage(this.subId));
  }

  close(): void {
    this.socket.close();
  }
}
