/**
 * Tor transport types shared by the manager, the native backend, and the UI.
 */

/**
 * Pluggable transports we support, all implemented by the bundled IPtProxy 5.5.0 binary.
 * - webtunnel: WebSocket-over-HTTPS to a real website on :443. Indistinguishable from
 *   ordinary HTTPS browsing — the strongest "hide that it's Tor" option, with obfs4-class
 *   speed. This is the DEFAULT.
 * - obfs4: fully-encrypted random bytes. Fast, but the high-entropy stream is itself a
 *   fingerprint that modern DPI flags; kept as a fallback.
 * - snowflake: WebRTC. Hard to block but high-latency/flaky; last-resort fallback.
 */
export type TransportType = 'webtunnel' | 'obfs4' | 'snowflake';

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
