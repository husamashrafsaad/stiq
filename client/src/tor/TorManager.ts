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
import type {SocksProxy, TorBackendEvent, TransportType} from './types';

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
  private unsubscribeBackend?: () => void;
  private timeoutHandle?: ReturnType<typeof setTimeout>;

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
    const merged: TorManagerOptions = {...this.options};
    if (overrides?.transport) {
      merged.transport = overrides.transport;
    }
    if (overrides?.bridgeLines && overrides.bridgeLines.length > 0) {
      merged.bridgeLines = overrides.bridgeLines;
    }
    const config = buildStartConfig(merged);

    return new Promise<ConnectionState>(resolve => {
      let settled = false;
      const settle = (final: ConnectionState) => {
        if (settled) {
          return;
        }
        settled = true;
        this.clearTimeout();
        resolve(final);
      };

      this.unsubscribeBackend = this.backend.subscribe(event => {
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
        this.socks = null;
        this.setState('offline');
        void this.backend.stop().catch(() => undefined);
        settle('offline');
      }, timeoutMs);

      this.setState('starting-tor');
      this.backend.start(config).catch(() => {
        this.socks = null;
        this.setState('offline');
        settle('offline');
      });
    });
  }

  async disconnect(): Promise<void> {
    this.clearTimeout();
    this.unsubscribeBackend?.();
    this.unsubscribeBackend = undefined;
    this.socks = null;
    await this.backend.stop().catch(() => undefined);
    this.setState('disconnected');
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
