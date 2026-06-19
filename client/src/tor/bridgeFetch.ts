/**
 * Bridge fetcher — queries the Tor Project moat/circumvention API for fresh obfs4 bridge
 * lines when the bundled bridges fail to connect.
 *
 * Tries two endpoints in order:
 *   1. Direct HTTPS to bridges.torproject.org (works on uncensored networks)
 *   2. Domain-fronted via the CDN77 edge (same CDN front used by Snowflake) — the TCP
 *      connection goes to cdn77.com but the Host header routes the request to the Tor
 *      Project's moat service, bypassing DNS/SNI-level blocking.
 *
 * This is a clearnet HTTPS call made BEFORE Tor is up — it fetches bridge addresses only,
 * never touches the relay or exposes user content. This is the same bootstrap pattern Tor
 * Browser uses (moat protocol, tor-browser-spec §3.3).
 */

const MOAT_PATH = '/moat/circumvention/settings';
const MOAT_DIRECT = `https://bridges.torproject.org${MOAT_PATH}`;
const MOAT_FRONTED = `https://1098762253.rsc.cdn77.org${MOAT_PATH}`;

const BODY = JSON.stringify({
  data: [{version: '0.1.0', settings: [], transports: ['obfs4']}],
});

const CONTENT_TYPE = 'application/vnd.api+json';

async function moatPost(url: string, hostOverride?: string): Promise<string[]> {
  const headers: Record<string, string> = {
    'Content-Type': CONTENT_TYPE,
    'Accept': CONTENT_TYPE,
  };
  if (hostOverride) {
    headers['Host'] = hostOverride;
  }
  const resp = await fetch(url, {method: 'POST', headers, body: BODY});
  if (!resp.ok) throw new Error(`moat HTTP ${resp.status}`);
  const json = (await resp.json()) as {
    data?: Array<{settings?: {bridges?: {bridge_strings?: string[]}}}>;
  };
  const lines = json?.data?.[0]?.settings?.bridges?.bridge_strings;
  if (!Array.isArray(lines) || lines.length === 0) {
    throw new Error('moat: empty bridge list');
  }
  return lines;
}

/**
 * Fetch fresh obfs4 bridge lines from the Tor Project moat API.
 * Returns an empty array if both endpoints fail (caller falls back to bundled bridges).
 * Times out after 15 s per attempt so a slow network doesn't block the retry cycle.
 */
export async function fetchFreshBridges(): Promise<string[]> {
  const timeout = (ms: number) =>
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('timeout')), ms),
    );

  // 1. Direct
  try {
    return await Promise.race([moatPost(MOAT_DIRECT), timeout(15_000)]);
  } catch {
    // blocked or slow — try domain-fronted
  }

  // 2. Domain-fronted via CDN77 (Host header routes to bridges.torproject.org)
  try {
    return await Promise.race([
      moatPost(MOAT_FRONTED, 'bridges.torproject.org'),
      timeout(15_000),
    ]);
  } catch {
    // both endpoints failed
  }

  return [];
}
