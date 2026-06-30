/**
 * TorManager — the single transport authority for the app (PLAN.md §3.2).
 *
 * It bootstraps the bundled Tor daemon over a bridge and tracks one connection state. It
 * is the ONLY source of a usable transport: `getSocksProxy()` returns a proxy strictly
 * while connected, and is null otherwise. There is no clearnet path. If Tor fails to
 * bootstrap, the manager settles in `offline` — it never falls back to a direct
 * connection. The WebSocket layer (Step 5) obtains its proxy exclusively from here.
 */
import {ALLOW_CLEARNET_FALLBACK} from '../config';
import type {ConnectionState} from '../connection';
import type {TorBackend} from './backend';
import {buildStartConfig} from './bridges';
import type {SocksProxy, TorBackendEvent, TorProgress, TransportType} from './types';

export interface TorManagerOptions {
  transport?: TransportType;
  bridgeLines?: string[];
  socksPort?: number;
  dataDir?: string;
  /** Bootstrap deadline; on expiry the manager goes offline (no fallback). */
  bootstrapTimeoutMs?: number;
}

const DEFAULT_BOOTSTRAP_TIMEOUT_MS = 60_000;

function eventToState(event: TorBackendEvent): ConnectionState {
  switch (event.kind) {
    case 'stopped':
      return 'disconnected';
    case 'starting':
      return 'starting-tor';
    case 'bootstrapping':
      return 'connecting-bridge';
    case 'connected':
      return 'connected';
    case 'error':
      return 'offline';
  }
}

export class TorManager {
  private state: ConnectionState = 'disconnected';
  private socks: SocksProxy | null = null;
  private readonly listeners = new Set<(state: ConnectionState) => void>();
  // Bootstrap-progress subscribers (separate from `listeners`): the connecting overlay wants the
  // percent + active transport, which `ConnectionState` does not carry. App-level and persistent
  // across attempts, like `listeners` — never cleared by supersede().
  private readonly progressListeners = new Set<(p: TorProgress) => void>();
  private unsubscribeBackend?: () => void;
  private timeoutHandle?: ReturnType<typeof setTimeout>;
  // Monotonic attempt id, bumped whenever an attempt is superseded (a new connect, or a
  // disconnect). Backend events and the bootstrap timeout from a superseded attempt are
  // ignored, so exactly one attempt ever drives state. This is what stops a stale Tor
  // instance — e.g. a late event from a torn-down attempt — from flipping the UI to
  // "connected" when the live circuit is actually gone.
  private generation = 0;
  // Resolver for the in-flight connect() promise, so a superseding connect/disconnect can
  // release it instead of leaving the caller awaiting forever.
  private releaseInFlight?: (state: ConnectionState) => void;

  constructor(
    private readonly backend: TorBackend,
    private readonly options: TorManagerOptions = {},
  ) {
    // Compile-time intent, enforced at runtime: this build must never allow clearnet.
    if (ALLOW_CLEARNET_FALLBACK) {
      throw new Error('ALLOW_CLEARNET_FALLBACK must be false: no clearnet transport is permitted');
    }
  }

  getState(): ConnectionState {
    return this.state;
  }

  /** The active SOCKS proxy, or null. Non-null ONLY while connected. */
  getSocksProxy(): SocksProxy | null {
    return this.state === 'connected' ? this.socks : null;
  }

  onChange(listener: (state: ConnectionState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Subscribe to bootstrap progress (percent + transport) for the connecting UI. */
  onProgress(listener: (p: TorProgress) => void): () => void {
    this.progressListeners.add(listener);
    return () => this.progressListeners.delete(listener);
  }

  /**
   * Start Tor and resolve once a terminal state is reached: `connected` on success,
   * `offline` on any error or bootstrap timeout. Never resolves to a clearnet path.
   * Pass `overrides` to select a different transport and/or use fresh bridges fetched at
   * runtime instead of the ones baked into `options` at construction time. This is how the
   * app prefers WebTunnel (with moat-fetched bridges) and falls back to obfs4.
   */
  async connect(overrides?: {
    transport?: TransportType;
    bridgeLines?: string[];
    /**
     * Per-attempt bootstrap deadline, overriding the constructor default. Lets the app try a
     * short "warm" deadline when reusing cached bridges + a warm dataDir, then fall back to a
     * longer "cold" deadline for the full fetch-and-bootstrap cascade.
     */
    bootstrapTimeoutMs?: number;
  }): Promise<ConnectionState> {
    if (this.state === 'connected') {
      return this.state;
    }
    // Supersede any in-flight attempt: tear down its subscription/timeout and release its
    // promise, so there is exactly one live backend subscription and one attempt driving
    // state at any time. (The old code subscribed afresh on every connect without ever
    // removing the previous listener — leaked subscriptions from dead attempts kept mutating
    // state, which both corrupted the reconnect logic and showed a false "connected".)
    const gen = this.supersede('disconnected');
    const merged: TorManagerOptions = {...this.options};
    if (overrides?.transport) {
      merged.transport = overrides.transport;
    }
    if (overrides?.bridgeLines && overrides.bridgeLines.length > 0) {
      merged.bridgeLines = overrides.bridgeLines;
    }
    const config = buildStartConfig(merged);

    return new Promise<ConnectionState>(resolve => {
      this.releaseInFlight = resolve;
      const isCurrent = (): boolean => this.generation === gen;
      const settle = (final: ConnectionState) => {
        if (!isCurrent()) {
          return;
        }
        this.clearTimeout();
        this.releaseInFlight = undefined;
        resolve(final);
        // The subscription is intentionally kept alive after a successful connect so the
        // manager keeps hearing about a later drop; it is removed by the next supersede().
      };

      this.unsubscribeBackend = this.backend.subscribe(event => {
        if (!isCurrent()) {
          return; // event from a superseded attempt — ignore
        }
        // Once connected, ignore stray 'bootstrapping' events. They arrive from a late
        // TorService STATUS broadcast (the native fast-path receiver maps STATUS_ON→95%,
        // STATUS_STARTING→50%) or a post-100% control line, and do NOT mean the circuit
        // dropped — only 'error'/'stopped' do. Letting them through would flip the UI back to
        // "Connecting…" while Tor is actually online and the relay is streaming.
        if (event.kind === 'bootstrapping' && this.state === 'connected') {
          return;
        }
        if (event.kind === 'bootstrapping') {
          // Surface live progress for the connecting overlay. `config.transport` is the resolved
          // transport for this attempt, so the UI can say "Trying obfs4… 45%".
          this.emitProgress({
            percent: event.percent,
            transport: config.transport,
            summary: event.summary,
          });
        }
        if (event.kind === 'connected') {
          this.socks = event.socks;
        }
        this.setState(eventToState(event));
        if (event.kind === 'connected') {
          settle('connected');
        } else if (event.kind === 'error') {
          this.socks = null;
          settle('offline');
        }
      });

      const timeoutMs =
        overrides?.bootstrapTimeoutMs ??
        this.options.bootstrapTimeoutMs ??
        DEFAULT_BOOTSTRAP_TIMEOUT_MS;
      this.timeoutHandle = setTimeout(() => {
        if (!isCurrent()) {
          return;
        }
        this.socks = null;
        this.setState('offline');
        void this.backend.stop().catch(() => undefined);
        settle('offline');
      }, timeoutMs);

      this.setState('starting-tor');
      this.backend.start(config).catch(() => {
        if (!isCurrent()) {
          return;
        }
        this.socks = null;
        this.setState('offline');
        settle('offline');
      });
    });
  }

  async disconnect(): Promise<void> {
    // Supersede invalidates any in-flight connect (releasing its promise and silencing its
    // events) so a deliberate disconnect can't be undone by an attempt that was mid-flight.
    this.supersede('disconnected');
    this.socks = null;
    await this.backend.stop().catch(() => undefined);
    this.setState('disconnected');
  }

  /**
   * End the current attempt: clear its timeout, remove its backend subscription, release any
   * pending connect() promise with `release`, and bump the generation so any late event or
   * timer from that attempt becomes a no-op. Returns the new generation for the next attempt.
   */
  private supersede(release: ConnectionState): number {
    this.clearTimeout();
    this.unsubscribeBackend?.();
    this.unsubscribeBackend = undefined;
    const release_ = this.releaseInFlight;
    this.releaseInFlight = undefined;
    const gen = ++this.generation;
    release_?.(release);
    return gen;
  }

  private setState(next: ConnectionState): void {
    if (next === this.state) {
      return;
    }
    this.state = next;
    for (const listener of this.listeners) {
      listener(next);
    }
  }

  private emitProgress(p: TorProgress): void {
    for (const listener of this.progressListeners) {
      listener(p);
    }
  }

  private clearTimeout(): void {
    if (this.timeoutHandle !== undefined) {
      clearTimeout(this.timeoutHandle);
      this.timeoutHandle = undefined;
    }
  }
}

/**
 * The single chokepoint for obtaining a transport. Throws unless Tor is connected — used
 * by the WebSocket layer so there is exactly one way to reach the relay, and it is Tor.
 */
export function requireTorTransport(manager: TorManager): SocksProxy {
  const socks = manager.getSocksProxy();
  if (!socks) {
    throw new Error('offline: no Tor circuit; refusing any non-Tor connection');
  }
  return socks;
}
