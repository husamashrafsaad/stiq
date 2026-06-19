/**
 * Bridge / pluggable-transport configuration (PLAN.md §3.2).
 *
 * The app defaults to obfs4 bridges to disguise Tor traffic as random bytes and bypass
 * DPI; Snowflake is the togglable second transport (looks like WebRTC). The native layer
 * owns the `ClientTransportPlugin` line (it knows the bundled PT binary path); this module
 * produces the `UseBridges` + `Bridge` lines from the configured bridge set.
 */
import type {TransportType, TorStartConfig} from './types';

/**
 * PREFERRED_TRANSPORT is what the app tries FIRST: WebTunnel wraps Tor in
 * WebSocket-over-HTTPS to a real website on :443, so to a censor it is indistinguishable
 * from ordinary HTTPS browsing (no obfs4-style "random bytes" fingerprint) while keeping
 * obfs4-class speed. It is implemented by the bundled IPtProxy 5.5.0 (Lyrebird). WebTunnel
 * bridges are secret per-deployment and rotate, so they are fetched live from the moat API
 * (see bridgeFetch.ts) rather than hardcoded.
 *
 * DEFAULT_TRANSPORT is the zero-network fallback used when no WebTunnel bridges could be
 * fetched: obfs4 with the bundled bridge set. Slower to evade modern DPI, but needs no
 * network round-trip to start.
 */
export const PREFERRED_TRANSPORT: TransportType = 'webtunnel';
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
  'obfs4 51.222.13.177:80 5EDAC3B810E12B01F6FD8050D2FD3E277B289A08 cert=2uplIpLQ0q9+0qMFrK5pkaYRDOe460LL9WHBvatgkuRr/SL31wBOEupaMMJ6koRE6Ld0ew iat-mode=0',
  'obfs4 212.83.43.74:443 39562501228A4D5E27FCA4C0C81A01EE23AE3EE4 cert=PBwr+S8JTVZo6MPdHnkTwXJPILWADLqfMGoVvhZClMq/Urndyd42BwX9YFJHZnBB3H0XCw iat-mode=1',
  'obfs4 146.57.248.225:22 10A6CD36A537FCE513A322361547444B393989F0 cert=K1gDtDAIcUfeLqbstggjIw2rtgIKqdIhUlHp82XRqNSq/mtAjp1BIC9vHKJ2FAEpGssTPw iat-mode=0',
  'obfs4 209.148.46.65:443 74FAD13168806246602538555B5521A0383A1875 cert=ssH+9rP8dG2NLDN2XuFw63hIO/9MNNinLmxQDpVa+7kTOa9/m+tGWT1SmSYpQ9uTBGa6Hw iat-mode=0',
  'obfs4 212.83.43.95:443 BFE712113A72899AD685764B211FACD30FF52C31 cert=ayq0XzCwhpdysn5o0EyDUbmSOx3X/oTEbzDMvczHOdBJKlvIdHHLJGkZARtT4dcBFArPPg iat-mode=1',
  'obfs4 37.218.245.14:38224 D9A82D2F9C2F65A18407B1D2B764F130847F8B5D cert=bjRaMrr1BRiAW8IE9U5z27fQaYgOhX1UCmOpg2pFpoMvo6ZgQMzLsaTzzQNTlm7hNcb+Sg iat-mode=0',
  'obfs4 45.145.95.6:27015 C5B7CD6946FF10C5B3E89691A7D3F2C122D2117C cert=TD7PbUO0/0k6xYHMPW3vJxICfkMZNdkRrb63Zhl5j9dW3iRGiCx0A7mPhe5T2EDzQ35+Zw iat-mode=0',
];

/**
 * Snowflake bridge lines — current Tor Browser built-in defaults (tor-browser-build
 * pt_config.json, Bug 41574, Oct 2025). Both bridges share the same CDN77 broker front;
 * they differ only in relay IP/fingerprint.
 *
 * The `ice=` list MUST carry multiple STUN servers: NAT traversal for the WebRTC rendezvous
 * needs several reachable STUN endpoints. A single STUN server (e.g. only Google's) makes
 * the rendezvous fail when that one is rate-limited or blocked — Tor then stalls at
 * "Bootstrapped 10% (conn_done)" because it connected to the PT but never found a proxy.
 */
const SNOWFLAKE_BROKER =
  'url=https://1098762253.rsc.cdn77.org/ ' +
  'fronts=www.cdn77.com,www.phpmyadmin.net ' +
  'ice=stun:stun.l.google.com:19302,stun:stun.antisip.com:3478,' +
  'stun:stun.bluesip.net:3478,stun:stun.dus.net:3478,stun:stun.epygi.com:3478,' +
  'stun:stun.sonetel.com:3478,stun:stun.uls.co.za:3478,stun:stun.voipgate.com:3478,' +
  'stun:stun.voys.nl:3478 utls-imitate=hellorandomizedalpn';

export const DEFAULT_SNOWFLAKE_BRIDGES: readonly string[] = [
  'snowflake 192.0.2.3:80 2B280B23E1107BB62ABFC40DDCC8824814F80A72 ' +
    'fingerprint=2B280B23E1107BB62ABFC40DDCC8824814F80A72 ' +
    SNOWFLAKE_BROKER,
  'snowflake 192.0.2.4:80 8838024498816A039FCBBAB14E6F40A0843051FA ' +
    'fingerprint=8838024498816A039FCBBAB14E6F40A0843051FA ' +
    SNOWFLAKE_BROKER,
];

/**
 * WebTunnel bridge lines. These are secret per-deployment and rotate frequently (a public,
 * well-known WebTunnel bridge gets its domain blocked quickly), so the app does NOT ship a
 * hardcoded set — it fetches live WebTunnel bridges from the moat API at startup
 * (bridgeFetch.ts). Provision private WebTunnel bridges out of band and paste them here only
 * if you want a zero-network bootstrap path. Format:
 *   webtunnel <ip>:443 <FINGERPRINT> url=https://<domain>/<path> ver=0.0.2
 */
export const DEFAULT_WEBTUNNEL_BRIDGES: readonly string[] = [];

/** The default bridge lines for a transport. */
export function defaultBridgeLines(transport: TransportType): string[] {
  switch (transport) {
    case 'snowflake':
      return [...DEFAULT_SNOWFLAKE_BRIDGES];
    case 'webtunnel':
      return [...DEFAULT_WEBTUNNEL_BRIDGES];
    default:
      return [...DEFAULT_OBFS4_BRIDGES];
  }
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
