/**
 * Tor transport types shared by the manager, the native backend, and the UI.
 */

/**
 * Transports we support. `direct` is plain Tor; the rest are pluggable transports
 * implemented by the bundled IPtProxy 5.5.0 binary.
 * - direct: no pluggable transport, no bridges — a normal Tor circuit to public guard
 *   relays over clearnet. By far the most reliable and fastest path on an open (uncensored)
 *   network, where flaky bridges only get in the way. Tried FIRST; falls back to bridges
 *   when direct Tor is blocked.
 * - webtunnel: WebSocket-over-HTTPS to a real website on :443. Indistinguishable from
 *   ordinary HTTPS browsing — the strongest "hide that it's Tor" option, with obfs4-class
 *   speed.
 * - obfs4: fully-encrypted random bytes. Fast, but the high-entropy stream is itself a
 *   fingerprint that modern DPI flags; kept as a fallback.
 * - snowflake: WebRTC. Hard to block but high-latency/flaky; last-resort fallback.
 */
export type TransportType = 'direct' | 'webtunnel' | 'obfs4' | 'snowflake';

/** A local SOCKS5 proxy exposed by the bundled Tor daemon. */
export interface SocksProxy {
  host: string;
  port: number;
}

/** Everything the native Tor daemon needs to start a bridged circuit. */
export interface TorStartConfig {
  transport: TransportType;
  /** torrc `Bridge` lines for the chosen transport. */
  bridgeLines: string[];
  /** Requested local SOCKS port; 0 lets Tor pick a free one. */
  socksPort: number;
  /** App-private directory for Tor's state. */
  dataDir?: string;
}

/**
 * Status events emitted by the native backend as Tor boots and connects.
 * `connected` carries the SOCKS proxy the app must route ALL traffic through.
 */
export type TorBackendEvent =
  | { kind: 'stopped' }
  | { kind: 'starting' }
  | { kind: 'bootstrapping'; percent: number; summary?: string }
  | { kind: 'connected'; socks: SocksProxy }
  | { kind: 'error'; message: string };

/**
 * Live bootstrap progress for the connecting UI — the percent and which transport is being
 * tried, surfaced separately from `ConnectionState` (which collapses all bootstrap steps to
 * `connecting-bridge`). Emitted by `TorManager.onProgress`.
 */
export interface TorProgress {
  percent: number;
  transport: TransportType;
  summary?: string;
}
