/**
 * Bridge fetcher — queries the Tor Project moat/circumvention API for fresh bridge lines
 * (WebTunnel or obfs4) when the bundled bridges are absent or fail to connect.
 *
 * Tries three sources in order:
 *   1. Direct HTTPS to bridges.torproject.org (works on uncensored networks)
 *   2. Domain-fronted via the CDN77 edge (same CDN front used by Snowflake) — the TCP
 *      connection goes to cdn77.com but the Host header routes the request to the Tor
 *      Project's moat service, bypassing DNS/SNI-level blocking.
 *   3. GitHub raw bridge-collector (scriptzteam/Tor-Bridges-Collector) — a community repo
 *      that polls the official Tor distribution hourly and commits fresh bridge lines.
 *      raw.githubusercontent.com is a CDN-served static file, reachable on most ISPs
 *      even when bridges.torproject.org is fully blocked. Serves BOTH obfs4 and webtunnel
 *      (see GITHUB_WEBTUNNEL_URLS — webtunnel was wrongly excluded from this hop until
 *      2026-07-27). Returns a random 12-line subset so different clients present different
 *      bridge sets, validated and de-duplicated by `githubBridgeLines`.
 *
 * This is a clearnet HTTPS call made BEFORE Tor is up — it fetches bridge addresses only,
 * never touches the relay or exposes user content. This is the same bootstrap pattern Tor
 * Browser uses (moat protocol, tor-browser-spec §3.3).
 *
 * RESIDUAL EXPOSURE (audit #50): the DIRECT and GitHub hops are NOT domain-fronted, so their
 * destination CDN (and any on-path observer) sees the device's real IP fetching Tor bridge lists —
 * a Tor/STIQ-bootstrap signal outside Tor. Only the CDN77-fronted moat hop hides the destination
 * behind an unrelated SNI/Host. When the user has explicitly selected a censored/bridged connection
 * mode, pass `{frontedOnly: true}` so ONLY the fronted hop is used and the bootstrap intent is never
 * revealed to the direct/GitHub destinations. (Even the fronted hop still exposes the real IP to the
 * fronting CDN; this matches Tor Browser's moat posture and is the accepted tradeoff.)
 *
 * PROTOCOL CHECK (2026-07-27): endpoint paths/hosts below were re-verified against Tor Project's
 * own infrastructure where reachable. `bridges.torproject.org` and `gitlab.torproject.org` do not
 * resolve from this dev sandbox, so this was done via: (a) guardianproject/orbot-android's
 * `scripts/update-bridges.sh`, which runs `wget https://bridges.torproject.org/moat/circumvention/
 * builtin` — the "builtin" endpoint, a sibling of the "settings" endpoint this file calls under the
 * same `/moat/circumvention/` prefix — confirming that path prefix and the CDN77 host
 * (`1098762253.rsc.cdn77.org`, the same one Snowflake's broker uses — see bridges.ts) are both still
 * correct and current; (b) pkg.go.dev's rendering of rdsys's actual Go source
 * (gitlab.torproject.org/tpo/anti-censorship/rdsys, pkg/usecases/distributors/moat) for the response
 * shape — see moatBridgeStrings() below, which found and fixed a real mismatch. The request body
 * shape (`{data:[{version,settings,transports}]}`) matches moat's documented JSON-API-style envelope
 * (protocol version "0.1.0") and was not changed.
 */
import type {TransportType} from './types';
// The one place in TS that encodes the wire shape of a bridge line (the same validator the custom-
// bridge paste box in Settings runs on untrusted input). Used ONLY on the GitHub-collector hop
// below — a bulk, unvetted community scrape — never on a moat response: moat is Tor Project's own
// distributor, and its obfs4 lines have historically used shorter/differently-shaped fingerprint
// fields than OBFS4_RE demands, so validating them here would silently empty a legitimate fetch.
import {validateBridgeLine} from './torSettings';

const MOAT_PATH = '/moat/circumvention/settings';
const MOAT_DIRECT = `https://bridges.torproject.org${MOAT_PATH}`;
const MOAT_FRONTED = `https://1098762253.rsc.cdn77.org${MOAT_PATH}`;
// Community obfs4 bridge collectors, tried in order. The scriptzteam repo has used both `main`
// and `master` as its default branch over its life, and raw.githubusercontent.com serves them
// at different ref paths — listing both means a branch rename can't silently break the fetch.
// Re-verified 2026-07-27: GitHub's API 301-redirects .../branches/master -> .../branches/main
// (confirming the rename actually happened), and raw.githubusercontent.com serves bridges-obfs4
// successfully at BOTH ref names today, so both URLs below are live, not dead weight.
const GITHUB_OBFS4_URLS = [
  'https://raw.githubusercontent.com/scriptzteam/Tor-Bridges-Collector/main/bridges-obfs4',
  'https://raw.githubusercontent.com/scriptzteam/Tor-Bridges-Collector/master/bridges-obfs4',
] as const;
/**
 * The SAME collector's webtunnel list. Added 2026-07-27, replacing a comment in `fetchFreshBridges`
 * that claimed "WebTunnel lines in that repo use RFC 3849 anonymised IPs and cannot be used
 * directly" — that claim was WRONG and it left the app's single most important anti-censorship
 * transport with exactly one live source (moat), on precisely the networks where moat is blocked.
 *
 * Verified 2026-07-27 by fetching the file and cross-checking against a real bridge operator's own
 * published lines (Emerald Onion): a webtunnel bridge line's address field is a PLACEHOLDER by
 * design — `[2001:db8:…]:443`, sometimes even an RFC 1918 IPv4 — because the client dials `url=`
 * over HTTPS and never touches that address; it exists only to give tor a unique addr:port key.
 * That is what BridgeDB itself hands out, so these lines are ordinary distributable webtunnel
 * bridges, not redacted ones. Tor Project publishes NO built-in webtunnel set (see
 * bridges.ts::DEFAULT_WEBTUNNEL_BRIDGES), so this collector is the only non-moat source there is.
 *
 * Lines from here are the least-trusted input in this file, so unlike the moat hops they are run
 * through `validateBridgeLine` and de-duplicated (see `githubBridgeLines`).
 */
const GITHUB_WEBTUNNEL_URLS = [
  'https://raw.githubusercontent.com/scriptzteam/Tor-Bridges-Collector/main/bridges-webtunnel',
  'https://raw.githubusercontent.com/scriptzteam/Tor-Bridges-Collector/master/bridges-webtunnel',
] as const;

/** Which transports the GitHub collector hop can serve, and from where. */
const GITHUB_URLS: Partial<Record<TransportType, readonly string[]>> = {
  obfs4: GITHUB_OBFS4_URLS,
  webtunnel: GITHUB_WEBTUNNEL_URLS,
};

const CONTENT_TYPE = 'application/vnd.api+json';

function moatBody(transport: TransportType): string {
  return JSON.stringify({
    data: [{version: '0.1.0', settings: [], transports: [transport]}],
  });
}

/**
 * One rdsys `Settings` element: `{Bridges BridgeSettings}` — a single bridge-type recommendation.
 * `type` is rdsys's `BridgeSettings.BridgeType` field (`json:"type"`) — the discriminator that says
 * which transport `bridge_strings` below actually belongs to. `Settings` being an ARRAY (see
 * moatBridgeStrings' doc comment) means a single moat response can legitimately carry more than one
 * entry — e.g. one obfs4 recommendation and one snowflake recommendation side by side — so this field
 * is NOT redundant with the single `transport` this file requested; it is the only way to tell which
 * entry is which once there's more than one.
 */
interface MoatSettingsEntry {
  bridges?: {type?: string; bridge_strings?: string[]};
}

/**
 * Flatten a moat response's `data[0].settings` into bridge line strings for the REQUESTED transport
 * only, accepting EITHER shape the real API can plausibly send instead of committing to one and
 * silently returning nothing if that guess is wrong:
 *   - an ARRAY of `{bridges: {bridge_strings}}` — what rdsys's actual Go source declares:
 *     `type CircumventionSettings struct { Settings []Settings }` and
 *     `type Settings struct { Bridges BridgeSettings }` (gitlab.torproject.org/tpo/anti-censorship/
 *     rdsys, pkg/usecases/distributors/moat — confirmed via pkg.go.dev on 2026-07-27, since
 *     gitlab.torproject.org itself doesn't resolve from this dev sandbox). `Settings` being an
 *     array (there can be more than one bridge-type recommendation) means the correct access path
 *     is `settings[i].bridges`, not `settings.bridges`.
 *   - a single flat `{bridges: {bridge_strings}}` object — what this function assumed before
 *     2026-07-27 (i.e. `settings.bridges` directly). A Tor Project forum thread ("Moat
 *     circumvention/map violate the documentation by provide bridge_strings") reports the live
 *     server's actual output has NOT always matched its documented/struct shape, so this shape
 *     is kept as a fallback rather than deleted outright.
 *
 * FILTERING (fixes a real mixing bug): the array shape means moat can return recommendations for
 * MULTIPLE transports in one response (moatBody() only requests one, but nothing guarantees the
 * server honors that narrowly). Concatenating every entry's bridge_strings unconditionally — what
 * this function did right after gaining array support — means asking for obfs4 could silently
 * return snowflake lines mixed into the result, which the caller then dials as if they were obfs4
 * bridges. An entry is kept only if it carries NO `type` (the flat/legacy shape above, and the
 * documented case where a live response doesn't match rdsys's own struct, never included one) or its
 * `type` matches the requested transport; an entry that NAMES a different transport is dropped. This
 * is the only filter in the pipeline — App.tsx's obfs4 caller (resolveBridges) does not re-validate
 * the returned lines by transport the way its webtunnel/seeded-bridge sibling does, so this function
 * is the sole guard.
 */
function moatBridgeStrings(
  settings: MoatSettingsEntry | MoatSettingsEntry[] | undefined,
  transport: TransportType,
): string[] {
  const entries = Array.isArray(settings) ? settings : settings ? [settings] : [];
  return entries
    .filter(entry => {
      const type = entry?.bridges?.type;
      return type === undefined || type === transport;
    })
    .flatMap(entry => entry?.bridges?.bridge_strings ?? []);
}

async function moatPost(
  url: string,
  body: string,
  timeoutMs: number,
  transport: TransportType,
  hostOverride?: string,
): Promise<string[]> {
  const headers: Record<string, string> = {
    'Content-Type': CONTENT_TYPE,
    'Accept': CONTENT_TYPE,
  };
  if (hostOverride) {
    headers['Host'] = hostOverride;
  }
  // Same abort-on-timeout pattern as fetchOneGithubObfs4 below: without this, a losing
  // attempt's fetch keeps running in the background after we move on to the next fallback,
  // and a censored-network retry loop accumulates leaked in-flight requests over time.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {method: 'POST', headers, body, signal: controller.signal});
    if (!resp.ok) throw new Error(`moat HTTP ${resp.status}`);
    const json = (await resp.json()) as {
      data?: Array<{settings?: MoatSettingsEntry | MoatSettingsEntry[]}>;
    };
    const lines = moatBridgeStrings(json?.data?.[0]?.settings, transport);
    if (lines.length === 0) {
      throw new Error('moat: empty bridge list');
    }
    return lines;
  } finally {
    clearTimeout(timer);
  }
}

function shuffleSlice(arr: string[], n: number): string[] {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = copy[i]!;
    copy[i] = copy[j]!;
    copy[j] = tmp;
  }
  return copy.slice(0, Math.min(n, copy.length));
}

/** `ver=0.0.3` → [0,0,3]; absent/garbage → [] (sorts lowest). Used to pick a bridge's newest line. */
function parseVer(line: string): number[] {
  const m = /(?:^|\s)ver=(\d+(?:\.\d+)*)/.exec(line);
  if (!m) return [];
  return m[1]!.split('.').map(n => Number(n));
}

/** True when a > b, comparing version tuples component-wise (missing components count as 0). */
function verGreater(a: number[], b: number[]): boolean {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
}

/**
 * Parse a collector file into usable bridge lines for ONE transport.
 *
 * Beyond the transport-prefix filter the obfs4 path always had, this now:
 *   - runs every line through `validateBridgeLine` and keeps only those the app's own parser calls
 *     that exact transport (this file is the only guard on collector output — App.tsx's obfs4
 *     caller does not re-validate), and
 *   - collapses a bridge that appears MORE THAN ONCE to its newest line. The webtunnel list carries
 *     the same fingerprint several times with different `ver=` values — the bridge's history, not
 *     several bridges — and handing arti two entries for one addr:port is at best wasted circuits
 *     and at worst a config it rejects outright. Keyed on the fingerprint (field 3), the identity
 *     that actually distinguishes bridges; the highest `ver=` wins, since an older protocol version
 *     is the one our bundled client is more likely to have dropped support for.
 */
export function githubBridgeLines(text: string, transport: TransportType): string[] {
  const best = new Map<string, string>();
  const order: string[] = [];
  for (const raw of text.split(/\r\n|\r|\n/)) {
    const line = raw.trim();
    if (!line.startsWith(`${transport} `)) continue;
    if (validateBridgeLine(line) !== transport) continue;
    // "<transport> <addr:port> <fingerprint> …" — fall back to the whole line when a collector
    // entry somehow has no third field, so an odd line de-dupes against itself rather than
    // colliding with every other odd line under a shared empty key.
    const key = line.split(/\s+/)[2] ?? line;
    const prev = best.get(key);
    if (prev === undefined) {
      best.set(key, line);
      order.push(key);
    } else if (verGreater(parseVer(line), parseVer(prev))) {
      best.set(key, line);
    }
  }
  return order.map(k => best.get(k)!);
}

async function fetchOneGithubList(
  url: string,
  timeoutMs: number,
  transport: TransportType,
): Promise<string[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {signal: controller.signal});
    if (!resp.ok) throw new Error(`github HTTP ${resp.status}`);
    const lines = githubBridgeLines(await resp.text(), transport);
    if (lines.length === 0) throw new Error('github: empty bridge list');
    return lines;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchGithubBridges(transport: TransportType, timeoutMs: number): Promise<string[]> {
  const urls = GITHUB_URLS[transport];
  if (!urls) throw new Error(`github: no collector list for '${transport}'`);
  let lastErr: unknown;
  for (const url of urls) {
    try {
      // Return a random subset so different clients present different bridge sets, and a
      // generous 12 so enough survive the live/dead churn of a public collector.
      return shuffleSlice(await fetchOneGithubList(url, timeoutMs, transport), 12);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr ?? new Error(`github: all ${transport} mirrors failed`);
}

/** Tuning for a bridge fetch. */
export interface FetchBridgesOptions {
  /**
   * Use ONLY the domain-fronted moat hop — skip the non-fronted direct and GitHub hops so the
   * device's real IP never reveals Tor-bootstrap intent to those destinations (audit #50). Set this
   * when the user has selected a censored/bridged connection mode, where hiding bootstrap intent
   * matters more than the extra reachability the direct/GitHub fallbacks buy.
   */
  frontedOnly?: boolean;
}

/**
 * Fetch fresh bridge lines for the given transport from the Tor Project moat API,
 * falling back to a GitHub-hosted bridge collector when moat is blocked.
 * Defaults to WebTunnel — the preferred transport, whose bridges rotate and are not shipped
 * in the binary. Returns an empty array if all sources fail (caller falls back to the
 * bundled bridge set). Times out per attempt so a slow network doesn't block the retry cycle.
 *
 * With `frontedOnly`, only the CDN77-fronted moat hop is attempted, so the non-fronted direct and
 * GitHub hops never expose the real IP's Tor-bootstrap intent (audit #50).
 */
export async function fetchFreshBridges(
  transport: TransportType = 'webtunnel',
  opts: FetchBridgesOptions = {},
): Promise<string[]> {
  const body = moatBody(transport);

  // 1. Direct — NON-fronted, exposes real IP + bootstrap intent to bridges.torproject.org. Skipped
  //    in frontedOnly mode.
  if (!opts.frontedOnly) {
    try {
      return await moatPost(MOAT_DIRECT, body, 15_000, transport);
    } catch {
      // blocked or slow — try domain-fronted
    }
  }

  // 2. Domain-fronted via CDN77 (Host header routes to bridges.torproject.org). The only hop that
  //    hides the destination, so it is always tried.
  try {
    return await moatPost(MOAT_FRONTED, body, 15_000, transport, 'bridges.torproject.org');
  } catch {
    // both moat endpoints failed
  }

  // 3. GitHub bridge collector — obfs4 AND webtunnel. NON-fronted, so skipped in frontedOnly mode.
  //    webtunnel was excluded here until 2026-07-27 on the belief that the collector's WebTunnel
  //    lines "use RFC 3849 anonymised IPs and cannot be used directly"; they are not anonymised —
  //    a placeholder address is the normal shape of a webtunnel line, which is dialed by `url=`
  //    (see GITHUB_WEBTUNNEL_URLS). That mistake left webtunnel — the transport that still works
  //    against DPI that obfs4 no longer evades — with moat as its ONLY source, i.e. no source at
  //    all on the censored networks it exists for. There is no bundled webtunnel set to fall back
  //    to either (bridges.ts::DEFAULT_WEBTUNNEL_BRIDGES; Tor Project publishes no builtin one), so
  //    this hop is the difference between a webtunnel rung that can dial and one that is skipped.
  if (GITHUB_URLS[transport] && !opts.frontedOnly) {
    try {
      return await fetchGithubBridges(transport, 10_000);
    } catch {
      // github also unreachable — caller will use bundled bridges
    }
  }

  return [];
}
