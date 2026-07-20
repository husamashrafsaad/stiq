/**
 * Draft embed tokens — a SELF-CONTAINED, UNPUBLISHED piece of writing that can be dropped into a body
 * and read like a post, but is NOT a post: no likes, no comments, no space, no relay round-trip. It
 * travels purely as an embed. The author can save a draft "to embed"; anyone who then sees the embed
 * can read it in full and re-save it to embed onward. Mirrors channels/spaceEmbed.ts +
 * events/eventEmbed.ts — same base64url wire discipline, same never-throws parse, same "every renderer
 * must recognize the token" bug-#12 lesson.
 *
 * WHY self-contained: a draft was never published, so there is no event id or coordinate to resolve —
 * the token IS the content. Because it carries the whole body, an oversized draft is clamped at encode
 * (the composer warns when it trims) so the host event stays within relay size / token-weight limits.
 *
 * Wire format: `stiq:draft:<base64url(JSON)>` with short keys `{v:1, ti?, b, tg?, l?, cw?, p?, an?, ag?}`.
 */
import {utf8ToBytes, bytesToUtf8} from '@noble/hashes/utils.js';
import {bytesToBase64, base64ToBytes} from '../util/base64';
import type {GradientSpec} from '../media/gradient';
import {encodeGradient, decodeGradient} from '../media/gradient';
import {sanitizeSpaceName, sanitizeBody} from '../channels/spaceEmbed';

/** Scheme + namespace prefix every draft embed token starts with. */
export const DRAFT_EMBED_PREFIX = 'stiq:draft:';

/** Matches a draft embed token inside a longer body of text (base64url charset, no padding). */
export const DRAFT_EMBED_RE = /stiq:draft:[A-Za-z0-9_-]+/g;

/** A decoded draft embed — everything the read view needs, fully offline. */
export interface DraftRef {
  title?: string;
  /** The draft's full body (markdown, may be multi-line) — rendered by RichText in the read view. */
  body: string;
  tags: string[];
  /** Post-type label chosen in the composer (NIP-32 id), if any. */
  label?: string;
  /** Content-warning reason, when the author enabled CW. */
  contentWarning?: string;
  /** Original author's hex pubkey, if carried (drives the identity chip + gradient seed). */
  author?: string;
  authorName?: string;
  authorGradient?: GradientSpec;
}

/** Compact wire shape actually JSON-encoded into the token. */
interface DraftEmbedWire {
  v: 1;
  ti?: string; // title
  b: string; // body
  tg?: string[]; // tags
  l?: string; // label
  cw?: string; // content warning
  p?: string; // author pubkey (hex)
  an?: string; // author name
  ag?: string; // author gradient (encodeGradient)
}

/** Body clamp — a draft is a piece of writing, but an unbounded body would bloat the host event past
 * relay size / token-weight limits. The composer warns when a draft is trimmed to this. */
export const MAX_DRAFT_BODY_LEN = 8000;

/** Payload cap — comfortably above a clamped body + a title + a handful of small tags; anything larger
 * is corrupt or adversarial and is rejected before base64/JSON work. */
const MAX_PAYLOAD_LEN = 16384;

const MAX_TITLE_LEN = 200;
const MAX_TAGS = 12;
const MAX_TAG_LEN = 40;
const MAX_LABEL_LEN = 60;
const MAX_CW_LEN = 120;
const MAX_NAME_LEN = 80;

function toBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(s: string): Uint8Array {
  const base64 = s.replace(/-/g, '+').replace(/_/g, '/');
  const rem = base64.length % 4;
  const padded = rem === 0 ? base64 : base64 + '='.repeat(4 - rem);
  return base64ToBytes(padded);
}

function cleanTags(tags: unknown): string[] {
  if (!Array.isArray(tags)) return [];
  const out: string[] = [];
  for (const t of tags) {
    if (typeof t !== 'string') continue;
    const clean = sanitizeSpaceName(t.slice(0, MAX_TAG_LEN));
    if (clean) out.push(clean);
    if (out.length >= MAX_TAGS) break;
  }
  return out;
}

/** True when a draft's body would be trimmed by {@link encodeDraftEmbed} — the composer uses this to
 * warn the author BEFORE it silently ships a truncated copy. */
export function draftBodyWouldTrim(body: string): boolean {
  return sanitizeBody(body ?? '', MAX_DRAFT_BODY_LEN + 1).length > MAX_DRAFT_BODY_LEN;
}

/** Build a `stiq:draft:…` token carrying the whole draft, ready to read anywhere offline. */
export function encodeDraftEmbed(ref: {
  title?: string;
  body: string;
  tags?: string[];
  label?: string | null;
  contentWarning?: string;
  author?: string;
  authorName?: string;
  authorGradient?: GradientSpec;
}): string {
  const wire: DraftEmbedWire = {v: 1, b: sanitizeBody(ref.body ?? '', MAX_DRAFT_BODY_LEN)};
  if (ref.title) wire.ti = ref.title.slice(0, MAX_TITLE_LEN);
  const tags = cleanTags(ref.tags);
  if (tags.length) wire.tg = tags;
  if (ref.label) wire.l = ref.label.slice(0, MAX_LABEL_LEN);
  if (ref.contentWarning) wire.cw = ref.contentWarning.slice(0, MAX_CW_LEN);
  if (ref.author && /^[0-9a-f]{64}$/.test(ref.author)) {
    wire.p = ref.author;
    if (ref.authorName) wire.an = ref.authorName.slice(0, MAX_NAME_LEN);
    const ag = encodeGradient(ref.authorGradient);
    if (ag) wire.ag = ag;
  }
  return DRAFT_EMBED_PREFIX + toBase64Url(utf8ToBytes(JSON.stringify(wire)));
}

/**
 * Decode a `stiq:draft:…` token to a {@link DraftRef}. NEVER throws — any malformation yields `null`
 * so renderers fall back to plain text instead of crashing on untrusted body content. Every carried
 * string is sanitized + clamped HERE, protecting all current and future renderers.
 */
export function parseDraftEmbed(token: string): DraftRef | null {
  try {
    if (!token.startsWith(DRAFT_EMBED_PREFIX)) return null;
    const payload = token.slice(DRAFT_EMBED_PREFIX.length);
    if (!payload || payload.length > MAX_PAYLOAD_LEN) return null;
    const json = bytesToUtf8(fromBase64Url(payload));
    const wire = JSON.parse(json) as Partial<DraftEmbedWire> | null;
    if (!wire || typeof wire !== 'object') return null;
    const body = typeof wire.b === 'string' ? sanitizeBody(wire.b, MAX_DRAFT_BODY_LEN) : '';
    const ref: DraftRef = {body, tags: cleanTags(wire.tg)};
    if (typeof wire.ti === 'string' && wire.ti) {
      const clean = sanitizeSpaceName(wire.ti.slice(0, MAX_TITLE_LEN));
      if (clean) ref.title = clean;
    }
    if (typeof wire.l === 'string' && wire.l) {
      const clean = sanitizeSpaceName(wire.l.slice(0, MAX_LABEL_LEN));
      if (clean) ref.label = clean;
    }
    if (typeof wire.cw === 'string' && wire.cw) {
      const clean = sanitizeSpaceName(wire.cw.slice(0, MAX_CW_LEN));
      if (clean) ref.contentWarning = clean;
    }
    if (typeof wire.p === 'string' && /^[0-9a-f]{64}$/.test(wire.p)) {
      ref.author = wire.p;
      if (typeof wire.an === 'string' && wire.an) {
        const clean = sanitizeSpaceName(wire.an.slice(0, MAX_NAME_LEN));
        if (clean) ref.authorName = clean;
      }
      if (typeof wire.ag === 'string' && wire.ag) {
        const gradient = decodeGradient(wire.ag);
        if (gradient) ref.authorGradient = gradient;
      }
    }
    return ref;
  } catch {
    return null;
  }
}
