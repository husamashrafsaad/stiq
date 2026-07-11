/**
 * Issue verification (NEWSSTAND_ARCHITECTURE.md §7.5).
 *
 * An issue is honored only when BOTH hold:
 *   1. The signed manifest verifies (schnorr, via nostr-tools) and its author is the publication.
 *   2. The downloaded bundle's sha256 matches the sha256 the manifest committed to.
 *
 * The signed manifest is carried as a Nostr event envelope (reusing the app's existing crypto):
 * `content` is the JSON manifest; `pubkey`=issuer, `created_at`=publishedAt, `id`=issue id,
 * `sig`=signature. Using the event format is a signature-envelope choice only — issues do NOT ride
 * the community relay/event mechanism (that transport is out of scope; see §8).
 *
 * All parsing is defensive: the manifest is untrusted issuer input, so every field is validated and
 * a single malformed field rejects the whole issue (returns null) rather than throwing.
 */
import {verifyEvent, type Event} from 'nostr-tools/pure';
import {sha256Hex} from '../util/hash';
import {
  COVER_TEMPLATES,
  type Cover,
  type CoverParams,
  type CoverTemplate,
  type Issue,
  type Prominence,
  type Transport,
} from './types';

/**
 * Kind used for the issue-manifest signature envelope. Distinct from any community kind; issues are
 * not published to the community relay (§8), so this number only namespaces the signed object.
 */
export const NEWSSTAND_ISSUE_KIND = 30800;

/** Verify downloaded bundle bytes against the manifest's committed sha256 (lowercase hex compare). */
export function verifyBundleBytes(bytes: Uint8Array, expectedSha256: string): boolean {
  return sha256Hex(bytes) === expectedSha256.toLowerCase();
}

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const TRANSPORTS: readonly Transport[] = ['onion', 'clearnet', 'both'];

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every(x => typeof x === 'string');
}

function parseCover(raw: unknown): Cover | null {
  if (typeof raw !== 'object' || raw === null) {
    return null;
  }
  const o = raw as Record<string, unknown>;
  const template = o.template;
  if (typeof template !== 'string' || !COVER_TEMPLATES.includes(template as CoverTemplate)) {
    return null;
  }
  const p = (typeof o.params === 'object' && o.params !== null ? o.params : {}) as Record<string, unknown>;
  // Only known, primitive params survive — never arbitrary/markup fields (no-injection invariant).
  const params: CoverParams = {};
  if (typeof p.org === 'string') {params.org = p.org;}
  if (typeof p.label === 'string') {params.label = p.label;}
  if (typeof p.title === 'string') {params.title = p.title;}
  if (typeof p.subtitle === 'string') {params.subtitle = p.subtitle;}
  if (isStringArray(p.groups)) {params.groups = p.groups;}
  if (typeof p.strip === 'string') {params.strip = p.strip;}
  if (typeof p.foot === 'string') {params.foot = p.foot;}
  if (typeof p.photoNote === 'string') {params.photoNote = p.photoNote;}
  if (typeof p.spine === 'string' && HEX_COLOR.test(p.spine)) {params.spine = p.spine;}
  return {template: template as CoverTemplate, params};
}

function parseProminence(raw: unknown): Prominence | undefined {
  if (typeof raw !== 'object' || raw === null) {
    return undefined;
  }
  const o = raw as Record<string, unknown>;
  if ((o.period === 'week' || o.period === 'month') && typeof o.periodKey === 'string') {
    return {period: o.period, periodKey: o.periodKey};
  }
  return undefined;
}

/**
 * Parse + verify a signed issue-manifest event into an Issue. Returns null if the signature is
 * invalid or any field is malformed. Bundle bytes are verified separately (verifyBundleBytes) once
 * downloaded — this only establishes authorship + the manifest's integrity.
 */
export function parseAndVerifyIssue(event: Event): Issue | null {
  if (event.kind !== NEWSSTAND_ISSUE_KIND) {
    return null;
  }
  // Signature + author. verifyEvent recomputes the id and checks schnorr — a tampered manifest fails.
  if (!verifyEvent(event)) {
    return null;
  }

  let manifest: Record<string, unknown>;
  try {
    manifest = JSON.parse(event.content) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (typeof manifest !== 'object' || manifest === null) {
    return null;
  }

  const {label, title} = manifest;
  if (typeof label !== 'string' || typeof title !== 'string') {
    return null;
  }

  const cover = parseCover(manifest.cover);
  if (!cover) {
    return null;
  }

  const transport = manifest.transport;
  if (typeof transport !== 'string' || !TRANSPORTS.includes(transport as Transport)) {
    return null;
  }

  const bundleRaw = manifest.bundle;
  if (typeof bundleRaw !== 'object' || bundleRaw === null) {
    return null;
  }
  const b = bundleRaw as Record<string, unknown>;
  if (typeof b.size !== 'number' || !Number.isFinite(b.size) || b.size <= 0) {
    return null;
  }
  if (typeof b.sha256 !== 'string' || !HEX64.test(b.sha256.toLowerCase())) {
    return null;
  }
  const entry = typeof b.entry === 'string' && b.entry ? b.entry : 'index.html';

  const issue: Issue = {
    id: event.id,
    issuer: event.pubkey,
    publishedAt: event.created_at,
    label,
    title,
    cover,
    transport: transport as Transport,
    bundle: {size: b.size, sha256: b.sha256.toLowerCase(), entry},
    sig: event.sig,
  };
  if (typeof manifest.dek === 'string') {issue.dek = manifest.dek;}
  if (isStringArray(manifest.about)) {issue.about = manifest.about;}
  if (typeof manifest.tag === 'string') {issue.tag = manifest.tag;}
  const prom = parseProminence(manifest.prominence);
  if (prom) {issue.prominence = prom;}

  return issue;
}
