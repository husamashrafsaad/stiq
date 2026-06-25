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
  countMessage,
  type ReqFilter,
} from './protocol';
import type {RelaySocket} from './socket';
import type {EventStore} from './store';

/** A single REQ to open on (re)connect: a subscription id and its NIP-01 filter. */
export interface Subscription {
  subId: string;
  filter: ReqFilter;
}

/**
 * Builds the set of subscriptions to open each time the socket connects. Called fresh on
 * every open so it can read the current high-water mark (incremental `since`) and rotate
 * cover-traffic decoys. The default plan asks for the configured kinds incrementally; the
 * production app injects a plan that splits the feed from a scoped+decoyed DM request.
 */
export type SubscriptionPlan = () => Subscription[];

export interface RelayClientOptions {
  subId?: string;
  kinds?: number[];
  /** Override for tests; defaults to real NIP-01 signature verification. */
  verify?: (event: Event) => boolean;
  limit?: number;
  /**
   * Seconds to subtract from the cache high-water mark when computing the incremental
   * `since`, absorbing relay receive-lag and clock skew. Re-sent events dedupe on id.
   */
  overlapSeconds?: number;
  /** Override the default subscription plan (e.g. split feed + hybrid DM). */
  plan?: SubscriptionPlan;
  /** Publish acknowledgement timeout (ms). */
  publishTimeoutMs?: number;
}

/** Relay response to a published event (the OK frame). */
export interface PublishResult {
  accepted: boolean;
  message: string;
}

const DEFAULT_PUBLISH_TIMEOUT_MS = 60_000;
/** Default incremental overlap: re-request the last 5 minutes to cover relay lag. */
const DEFAULT_OVERLAP_SECONDS = 300;

export class RelayClient {
  private readonly subId: string;
  private readonly kinds: number[];
  private readonly verify: (event: Event) => boolean;
  private readonly limit?: number;
  private readonly overlapSeconds: number;
  private readonly plan: SubscriptionPlan;
  private readonly eventListeners = new Set<(event: Event) => void>();
  private readonly seenListeners = new Set<(event: Event) => void>();
  private readonly syncListeners = new Set<() => void>();
  private readonly pendingPublishes = new Map<string, (result: PublishResult) => void>();
  private readonly pendingCounts = new Map<string, (count: number) => void>();
  private countSeq = 0;
  /** One-off id-scoped fetches (e.g. quoted posts). subId → cleanup. */
  private readonly fetchSubs = new Map<string, () => void>();
  private fetchSeq = 0;
  /** Ids already fetched/in-flight so we don't re-request the same quoted post. */
  private readonly fetchedIds = new Set<string>();
  private readonly publishTimeoutMs: number;
  /** Sub ids opened by the last plan (used to route EVENT/EOSE for any of them). */
  private knownSubIds = new Set<string>();
  /** Sub ids still awaiting their EOSE; synced once empty. */
  private pendingSubs = new Set<string>();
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
    this.overlapSeconds = options.overlapSeconds ?? DEFAULT_OVERLAP_SECONDS;
    this.plan = options.plan ?? (() => this.defaultPlan());
    this.publishTimeoutMs = options.publishTimeoutMs ?? DEFAULT_PUBLISH_TIMEOUT_MS;
    this.socket.onOpen(() => this.sendSubscribe());
    this.socket.onMessage(data => this.handleMessage(data));
  }

  /**
   * Incremental `since` for the given kinds: the newest cached `created_at` minus the
   * overlap, or undefined for a cold cache (so the first sync is bounded by `limit`
   * instead). Re-requested events within the overlap window dedupe on id.
   */
  incrementalSince(kinds: number[]): number | undefined {
    const latest = this.store.latestCreatedAt(kinds);
    if (latest === undefined) {
      return undefined;
    }
    return Math.max(0, latest - this.overlapSeconds);
  }

  /** Single incremental subscription over the configured kinds. */
  private defaultPlan(): Subscription[] {
    const filter: ReqFilter = {kinds: this.kinds};
    const since = this.incrementalSince(this.kinds);
    if (since !== undefined) {
      filter.since = since;
    }
    if (this.limit != null) {
      filter.limit = this.limit;
    }
    return [{subId: this.subId, filter}];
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

  /**
   * NIP-45 COUNT: ask the relay to tally events matching `filter` (e.g. comments/reactions on a
   * post) without pulling the raw events — a bandwidth/battery win over Tor. Resolves null on
   * timeout or if the relay doesn't support COUNT (no reply).
   */
  count(filter: ReqFilter, timeoutMs = this.publishTimeoutMs): Promise<number | null> {
    const subId = `count:${this.countSeq++}`;
    return new Promise<number | null>(resolve => {
      const timer = setTimeout(() => {
        this.pendingCounts.delete(subId);
        resolve(null);
      }, timeoutMs);
      this.pendingCounts.set(subId, n => {
        clearTimeout(timer);
        resolve(n);
      });
      this.socket.send(countMessage(subId, [filter]));
    });
  }

  /**
   * Fetch specific events by id (e.g. a quoted post / NIP-18 embed not in the cache). Opens a
   * short, id-scoped REQ; matching events ingest into the store and the sub closes on EOSE.
   * No-ops for ids already requested this session.
   */
  fetchById(ids: string[]): void {
    const want = ids.filter(id => id && !this.fetchedIds.has(id));
    if (want.length === 0) return;
    for (const id of want) this.fetchedIds.add(id);
    const subId = `fetch:${this.fetchSeq++}`;
    this.knownSubIds.add(subId);
    const cleanup = (): void => {
      if (!this.fetchSubs.delete(subId)) return;
      this.knownSubIds.delete(subId);
      try { this.socket.send(closeMessage(subId)); } catch { /* socket gone */ }
    };
    this.fetchSubs.set(subId, cleanup);
    setTimeout(cleanup, 12_000);
    try {
      this.socket.send(reqMessage(subId, [{ids: want}]));
    } catch {
      cleanup();
    }
  }

  private sendSubscribe(): void {
    const subs = this.plan();
    this.synced = false;
    this.knownSubIds = new Set(subs.map(s => s.subId));
    this.pendingSubs = new Set(subs.map(s => s.subId));
    if (this.pendingSubs.size === 0) {
      this.markSynced();
      return;
    }
    for (const {subId, filter} of subs) {
      this.socket.send(reqMessage(subId, [filter]));
    }
  }

  private markSynced(): void {
    if (this.synced) {
      return;
    }
    this.synced = true;
    for (const listener of this.syncListeners) {
      listener();
    }
  }

  private handleMessage(data: string): void {
    const msg = parseRelayMessage(data);
    if (msg.type === 'EVENT' && this.knownSubIds.has(msg.subId)) {
      this.ingest(msg.event);
    } else if (msg.type === 'EOSE' && this.pendingSubs.has(msg.subId)) {
      this.pendingSubs.delete(msg.subId);
      if (this.pendingSubs.size === 0) {
        this.markSynced();
      }
    } else if (msg.type === 'EOSE' && this.fetchSubs.has(msg.subId)) {
      this.fetchSubs.get(msg.subId)?.();
    } else if (msg.type === 'OK') {
      const pending = this.pendingPublishes.get(msg.id);
      if (pending) {
        this.pendingPublishes.delete(msg.id);
        pending({accepted: msg.accepted, message: msg.message});
      }
    } else if (msg.type === 'COUNT') {
      const pending = this.pendingCounts.get(msg.subId);
      if (pending) {
        this.pendingCounts.delete(msg.subId);
        pending(msg.count);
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
    // Notify "seen" listeners for EVERY valid received event — even a duplicate. This is how a
    // freshly published optimistic write gets confirmed: the relay echoes our own event back, but
    // it's already in the local store (we saved it optimistically on publish), so store.save()
    // dedupes and the store-changing `eventListeners` below never fire. Echo-confirmation and
    // liveness must therefore key off "seen", not "newly stored".
    for (const listener of this.seenListeners) {
      listener(event);
    }
    if (!this.store.save(event)) {
      return false; // duplicate — already notified "seen" above
    }
    for (const listener of this.eventListeners) {
      listener(event);
    }
    return true;
  }

  /** Fires for every newly-stored event (drives feed re-render). */
  onEvent(cb: (event: Event) => void): () => void {
    this.eventListeners.add(cb);
    return () => this.eventListeners.delete(cb);
  }

  /**
   * Fires for every valid event received from the relay, INCLUDING duplicates already in the
   * store. Use this for echo-confirmation of our own optimistic writes and for connection
   * liveness, where "the relay sent us this id" matters more than "it changed the store".
   */
  onSeen(cb: (event: Event) => void): () => void {
    this.seenListeners.add(cb);
    return () => this.seenListeners.delete(cb);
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
    for (const subId of this.knownSubIds) {
      this.socket.send(closeMessage(subId));
    }
  }

  close(): void {
    this.socket.close();
  }
}
