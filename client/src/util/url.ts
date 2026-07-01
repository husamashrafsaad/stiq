/**
 * URL safety utilities for opening links and referencing media (PLAN.md §3.2).
 *
 * Pure and dependency-free. Used by the link-opening UI and the Tor fetch layer to:
 *   - classify a destination as a Tor `.onion` (stays inside Tor) vs clearnet (egresses via
 *     an exit node), so the UI can warn appropriately;
 *   - flag IDN/punycode homograph domains that could spoof a trusted site;
 *   - strip privacy-hostile tracking parameters (a per-recipient `?token=` is itself a
 *     deanonymization signal — it tells the poster exactly who clicked).
 */

export type UrlKind = 'onion' | 'clearnet' | 'invalid';

export interface UrlInfo {
  kind: UrlKind;
  /** Lowercased hostname, or '' when unparseable. */
  host: string;
  /** True only for an https:// origin. */
  secure: boolean;
  /** Normalized href, or the original string when unparseable. */
  href: string;
}

// A v3 onion host is exactly 56 base32 chars + ".onion". We also accept any ".onion" suffix
// for classification (v2 is dead, but a non-56 ".onion" is still unmistakably a Tor host).
const ONION_V3_RE = /^[a-z2-7]{56}\.onion$/i;
const ONION_ANY_RE = /\.onion$/i;

/** Any `.onion` host — used to decide whether a fetch can stay entirely inside Tor. */
export function isOnionHost(host: string): boolean {
  return ONION_ANY_RE.test(host);
}

/** Strict Tor v3 onion host (56 base32 + .onion). */
export function isV3OnionHost(host: string): boolean {
  return ONION_V3_RE.test(host);
}

/** Classify an http(s) URL. Non-http(s) schemes (javascript:, data:, app links) are invalid. */
export function classifyUrl(raw: string): UrlInfo {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return {kind: 'invalid', host: '', secure: false, href: raw};
  }
  const proto = u.protocol.toLowerCase();
  const host = u.hostname.toLowerCase();
  if (proto !== 'http:' && proto !== 'https:') {
    return {kind: 'invalid', host, secure: false, href: u.href};
  }
  return {
    kind: isOnionHost(host) ? 'onion' : 'clearnet',
    host,
    secure: proto === 'https:',
    href: u.href,
  };
}

export interface HomographResult {
  suspicious: boolean;
  /** Why it's flagged: a raw non-ASCII host, or an `xn--` (IDN) label. */
  reason?: 'non-ascii' | 'punycode';
}

/**
 * Detect display-spoofing hosts. A browser renders `xn--…` labels as their Unicode form,
 * which an attacker can use to mimic a trusted domain (e.g. Cyrillic "a" for Latin "a").
 * We don't decode (no Unicode tables on Hermes) — we flag, so the UI can show the literal
 * host and warn, the way Tor Browser surfaces punycode.
 */
export function detectHomograph(host: string): HomographResult {
  const h = host.toLowerCase();
  // Any code point outside printable ASCII (0x20-0x7e) — a browser would punycode it.
  for (let i = 0; i < h.length; i++) {
    const code = h.charCodeAt(i);
    if (code < 0x20 || code > 0x7e) {
      return {suspicious: true, reason: 'non-ascii'};
    }
  }
  if (h.split('.').some(label => label.startsWith('xn--'))) {
    return {suspicious: true, reason: 'punycode'};
  }
  return {suspicious: false};
}

// Known tracking query keys. Exact names plus prefixes (utm_source, utm_medium, ...).
const TRACKING_EXACT = new Set([
  'fbclid', 'gclid', 'gclsrc', 'dclid', 'msclkid', 'yclid', 'twclid', 'ttclid', 'wickedid',
  'mc_eid', 'mc_cid', 'igshid', 'igsh', 'rb_clickid', 's_cid', 'epik', 'mkt_tok', 'vero_id',
  'oly_enc_id', 'oly_anon_id', 'spm', 'scm', '_hsenc', '_hsmi', 'ref', 'ref_src', 'ref_url',
  'referrer', 'cmpid', 'campaign_id', 'fb_action_ids', 'fb_source', 'srsltid',
]);
const TRACKING_PREFIX = ['utm_', 'pk_', 'mtm_', 'matomo_', 'hsa_', 'ga_', 'wt_', 'at_custom', 'icid'];

// Host-specific share/attribution params. These only exist to tie a shared link back to whoever
// sent it (an instagram reel's `igsh`, a YouTube `si`, an X `s`/`t`), so we strip them to reduce a
// link to its shortest form. Kept host-scoped because some names are legitimate elsewhere — e.g.
// `t` is a play-position timestamp on YouTube but a share token on X. Ordered most-specific first.
const HOST_TRACKING: Array<{match: RegExp; keys: string[]}> = [
  {match: /(?:^|\.)youtu\.be$|(?:^|\.)youtube\.com$/, keys: ['si', 'feature', 'pp', 'ab_channel']},
  {match: /(?:^|\.)(?:x|twitter)\.com$/, keys: ['s', 't', 'cxt']},
  {match: /(?:^|\.)tiktok\.com$/, keys: ['is_from_webapp', 'sender_device', '_r', '_t', 'web_id']},
  {match: /(?:^|\.)facebook\.com$/, keys: ['mibextid', 'rdid', 'share_url']},
  {match: /(?:^|\.)reddit\.com$/, keys: ['share_id', 'correlation_id', 'ref_source', 'rdt']},
  {match: /(?:^|\.)(?:open\.)?spotify\.com$/, keys: ['si', 'nd']},
];

function hostTrackingKeys(host: string): Set<string> {
  const h = host.toLowerCase();
  const entry = HOST_TRACKING.find(e => e.match.test(h));
  return new Set(entry ? entry.keys : []);
}

function isTrackingKey(key: string, hostKeys: Set<string>): boolean {
  const k = key.toLowerCase();
  return TRACKING_EXACT.has(k) || hostKeys.has(k) || TRACKING_PREFIX.some(p => k.startsWith(p));
}

/**
 * Remove known tracking parameters. Returns the original string UNCHANGED when nothing was
 * stripped (so the result is byte-identical and `hasTrackingParams` is exact); returns a
 * normalized URL when at least one param was removed.
 *
 * Parses the query string from the raw string directly. Hermes does not implement
 * URL.search, URL.searchParams, URL.origin, or URL.pathname — only the constructor
 * (for validation) and URL.href/hostname/protocol are safe to call.
 */
export function stripTrackingParams(raw: string): string {
  let hostKeys: Set<string>;
  try {
    // Validate, and read the host (Hermes-safe) to pick up host-specific share params.
    hostKeys = hostTrackingKeys(new URL(raw).hostname);
  } catch {
    return raw;
  }
  const qIdx = raw.indexOf('?');
  if (qIdx === -1) {
    return raw;
  }
  const before = raw.slice(0, qIdx);
  const after = raw.slice(qIdx + 1);
  const hIdx = after.indexOf('#');
  const queryStr = hIdx === -1 ? after : after.slice(0, hIdx);
  const hash = hIdx === -1 ? '' : after.slice(hIdx);
  const pairs = queryStr.split('&');
  const kept: string[] = [];
  let removed = false;
  for (let i = 0; i < pairs.length; i++) {
    const pair = pairs[i];
    if (!pair) {
      continue;
    }
    const eqIdx = pair.indexOf('=');
    const rawKey = eqIdx === -1 ? pair : pair.slice(0, eqIdx);
    try {
      const key = decodeURIComponent(rawKey.replace(/\+/g, ' '));
      if (isTrackingKey(key, hostKeys)) {
        removed = true;
        continue;
      }
    } catch {
      // malformed percent-encoding — keep the pair as-is
    }
    kept.push(pair);
  }
  if (!removed) {
    return raw;
  }
  const qs = kept.join('&');
  return `${before}${qs ? `?${qs}` : ''}${hash}`;
}

/** Whether a URL carries any known tracking parameter. */
export function hasTrackingParams(raw: string): boolean {
  return stripTrackingParams(raw) !== raw;
}

/**
 * Resolve a redirect `Location` (which may be absolute, protocol-relative, root-relative, or
 * path-relative) against the request URL. Hand-rolled because React Native's `URL` polyfill
 * does not reliably support the two-argument `new URL(ref, base)` form.
 */
export function resolveRelativeUrl(base: string, ref: string): string {
  const r = ref.trim();
  // Any ref carrying its own scheme is absolute — return it verbatim so a non-http(s) scheme
  // (javascript:, data:, app links) reaches classifyUrl and is rejected, not turned into a path.
  if (/^[a-z][a-z0-9+.-]*:/i.test(r)) {
    return r;
  }
  let b: URL;
  try {
    b = new URL(base);
  } catch {
    return r;
  }
  if (r.startsWith('//')) {
    return `${b.protocol}${r}`;
  }
  if (r.startsWith('/')) {
    return `${b.protocol}//${b.host}${r}`;
  }
  const dir = b.pathname.replace(/[^/]*$/, '');
  return `${b.protocol}//${b.host}${dir}${r}`;
}

/** Display host without a leading `www.`; falls back to a trimmed raw string. */
export function prettyDomain(raw: string): string {
  const info = classifyUrl(raw);
  if (info.host) {
    return info.host.replace(/^www\./, '');
  }
  return raw.replace(/^https?:\/\//, '').slice(0, 40);
}
