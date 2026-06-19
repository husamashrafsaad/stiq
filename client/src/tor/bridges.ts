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
  'obfs4 195.52.28.139:1677 3234D58257F100D6B5D8AB6F43176E6946EFD513 cert=JN40FAQZkAzSvJt0hypm6xQH0OYBgrwTVolVV4zOGqJc2YUEQojYrU04Ti+NWTFue1VjNw iat-mode=0',
  'obfs4 80.117.71.159:7776 E42F63CE478894B205AC97091026F9CE16E81517 cert=0pWjNOOuRvdXZomLtWfumMl0xk+QmmZiJUM4OxMnY6LrMoDAdGCYJjqpAlz2YkKfj82iUA iat-mode=0',
  'obfs4 57.129.117.251:61919 85F9547D13078145C9D894AFB981BA6E4B880B61 cert=TZc+BzJg7PNIxRt0uXt3aYVmALDwV3y0UeYAioxrPfjS3Fz9lE5oTOzoX2ShaCxVtuA+UQ iat-mode=0',
  'obfs4 51.38.220.224:30996 22494A012CFA8C88B1D907E2CCB8409AC35B537B cert=dOPijSCG6FD89fYv5N2F9QoeK1od3tpG6VBE/kMY0Bt1aW/7aXPIzsENDoLWZe43gI8efw iat-mode=0',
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
