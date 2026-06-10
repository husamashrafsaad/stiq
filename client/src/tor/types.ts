/**
 * Tor transport types shared by the manager, the native backend, and the UI.
 */

/** Pluggable transports we support. obfs4 is the default; Snowflake is the toggle. */
export type TransportType = 'obfs4' | 'snowflake';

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
