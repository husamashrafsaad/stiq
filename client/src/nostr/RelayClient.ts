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
import {parseRelayMessage, reqMessage, closeMessage, type ReqFilter} from './protocol';
import type {RelaySocket} from './socket';
import type {EventStore} from './store';

export interface RelayClientOptions {
  subId?: string;
  kinds?: number[];
  /** Override for tests; defaults to real NIP-01 signature verification. */
  verify?: (event: Event) => boolean;
  limit?: number;
}

export class RelayClient {
  private readonly subId: string;
  private readonly kinds: number[];
  private readonly verify: (event: Event) => boolean;
  private readonly limit?: number;
  private readonly eventListeners = new Set<(event: Event) => void>();
  private readonly syncListeners = new Set<() => void>();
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
    this.socket.onOpen(() => this.sendSubscribe());
    this.socket.onMessage(data => this.handleMessage(data));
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
