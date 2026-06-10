/**
 * Bridge / pluggable-transport configuration (PLAN.md §3.2).
 *
 * The app defaults to obfs4 bridges to disguise Tor traffic as random bytes and bypass
 * DPI; Snowflake is the togglable second transport (looks like WebRTC). The native layer
 * owns the `ClientTransportPlugin` line (it knows the bundled PT binary path); this module
 * produces the `UseBridges` + `Bridge` lines from the configured bridge set.
 */
import type {TransportType, TorStartConfig} from './types';

export const DEFAULT_TRANSPORT: TransportType = 'obfs4';

/** Default local SOCKS port request (0 = let Tor pick a free port). */
export const DEFAULT_SOCKS_PORT = 0;

/**
 * PLACEHOLDER obfs4 bridge lines. These MUST be replaced with real bridges provisioned
 * out of band (e.g. from BridgeDB or a private bridge) before shipping — bundling a tiny,
 * public, well-known set risks them being blocked. Format:
 *   obfs4 <ip:port> <fingerprint> cert=<base64> iat-mode=0
 */
export const DEFAULT_OBFS4_BRIDGES: readonly string[] = [
  'obfs4 0.0.0.1:1 0000000000000000000000000000000000000000 cert=REPLACE_ME iat-mode=0',
];

/**
 * Snowflake bridge line using the public Snowflake broker/fronts. Verify these values
 * against the current Tor Browser defaults before shipping.
 */
export const DEFAULT_SNOWFLAKE_BRIDGES: readonly string[] = [
  'snowflake 192.0.2.3:80 2B280B23E1107BB62ABFC40DDCC8824814F80A72 ' +
    'fingerprint=2B280B23E1107BB62ABFC40DDCC8824814F80A72 ' +
    'url=https://1098762253.rsc.cdn77.org/ ' +
    'fronts=www.cdn77.com,www.phpmyadmin.net ' +
    'ice=stun:stun.l.google.com:19302 utls-imitate=hellorandomizedalpn',
];

/** The default bridge lines for a transport. */
export function defaultBridgeLines(transport: TransportType): string[] {
  return transport === 'snowflake'
    ? [...DEFAULT_SNOWFLAKE_BRIDGES]
    : [...DEFAULT_OBFS4_BRIDGES];
}

/**
 * The torrc lines this module is responsible for: enable bridges and list them.
 * The native layer prepends the matching `ClientTransportPlugin <transport> exec <path>`.
 */
export function buildTorrcBridgeLines(bridgeLines: string[]): string[] {
  if (bridgeLines.length === 0) {
    throw new Error('refusing to enable bridges with an empty bridge list');
  }
  return ['UseBridges 1', ...bridgeLines.map(line => `Bridge ${line}`)];
}

/** Assemble a complete start config, falling back to the transport's default bridges. */
export function buildStartConfig(opts?: {
  transport?: TransportType;
  bridgeLines?: string[];
  socksPort?: number;
  dataDir?: string;
}): TorStartConfig {
  const transport = opts?.transport ?? DEFAULT_TRANSPORT;
  const bridgeLines =
    opts?.bridgeLines && opts.bridgeLines.length > 0
      ? opts.bridgeLines
      : defaultBridgeLines(transport);
  return {
    transport,
    bridgeLines,
    socksPort: opts?.socksPort ?? DEFAULT_SOCKS_PORT,
    dataDir: opts?.dataDir,
  };
}
