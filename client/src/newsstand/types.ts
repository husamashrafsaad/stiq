/**
 * Newsstand — core consumer data model (NEWSSTAND_ARCHITECTURE.md §2).
 *
 * BUNDLE-ONLY: every issue is a full web experience (HTML/CSS/JS/WASM) rendered in the hermetic
 * viewer. There is NO lightweight text tier — `bundle` is required and there is no inline prose.
 * The one lightweight thing is the COVER: procedural metadata (a named template + typed params,
 * never issuer HTML), so the stand/fan-hero/doormat/archive render instantly before any download.
 *
 * The device is a pure CONSUMER: issuing/authoring/hosting and the transport mechanism are
 * off-device and out of scope here. Bytes arrive via the pluggable `IssueSource` seam (source.ts);
 * whatever their origin, the app verifies (sha256 + issuer signature) then renders from local
 * storage — never from a server.
 */

/**
 * The six procedural cover templates. A cover is ALWAYS one of these named templates plus typed
 * params — never issuer-supplied markup — so the cover renderer can never become an HTML-injection
 * surface (security invariant §7.7). Maps 1:1 onto the prototype's six publications:
 * Aphelion→starfield, Nightjar→mast-photo, Cold Harbor→numbers-station, Rootwork→almanac,
 * Static Fuzz→tape, The Quiet Post→plain-letter.
 */
export type CoverTemplate =
  | 'starfield'
  | 'mast-photo'
  | 'numbers-station'
  | 'almanac'
  | 'tape'
  | 'plain-letter';

export const COVER_TEMPLATES: readonly CoverTemplate[] = [
  'starfield',
  'mast-photo',
  'numbers-station',
  'almanac',
  'tape',
  'plain-letter',
] as const;

/**
 * Typed cover parameters. ONLY primitives (strings, string arrays, colour strings) — never HTML.
 * A renderer reads the fields relevant to its template and ignores the rest; all optional so one
 * shape serves every template. The renderer escapes/treats every value as plain text.
 */
export interface CoverParams {
  /** Publication display name shown on the cover masthead (e.g. "Nightjar"). */
  org?: string;
  /** Issuer's own issue numbering, verbatim (e.g. "Issue #4", "№ 12", "Dispatch 02"). */
  label?: string;
  /** Cover title, plain text (the renderer sets it as text, never innerHTML). */
  title?: string;
  /** Cover subtitle / standfirst, plain text. */
  subtitle?: string;
  /** numbers-station: the five-figure groups, each a string (e.g. "48801"). */
  groups?: string[];
  /** tape: the marquee strip phrases (e.g. "bootlegs · pirate FM"). */
  strip?: string;
  /** plain-letter: the footer register line. */
  foot?: string;
  /** mast-photo: a short textual placeholder describing the (client-rendered) duotone panel. */
  photoNote?: string;
  /** Spine / accent colour for this publication (hex, e.g. "#6b3fa8"). Validated on ingest. */
  spine?: string;
}

export interface Cover {
  template: CoverTemplate;
  params: CoverParams;
}

/** A publication's declared transport(s). Drives the 🧅/🌐 details chip and archive filter. */
export type Transport = 'onion' | 'clearnet' | 'both';

/** Issuer's declared publishing cadence (BACKEND.md §1). Ordered coarsest-last in cadence.ts. */
export type Cadence = 'weekly' | 'monthly' | 'seasonal' | 'irregular';

/** Reader's per-subscription receiving cap (BACKEND.md §3). Default 'latest'. */
export type Pace = 'latest' | 'weekly' | 'monthly';

/** Issuer's pick-of-period marker (BACKEND.md §2). */
export interface Prominence {
  period: 'week' | 'month';
  /** ISO-ish period key, e.g. "2026-W28" or "2026-07". */
  periodKey: string;
}

/** Reference to the issue's downloadable bundle. REQUIRED — every issue is a bundle. */
export interface BundleRef {
  /** Total bundle (zip) size in bytes; enforced against the ingest cap (§5). */
  size: number;
  /** sha256 (lowercase hex) of the whole zip; verified before an issue becomes "ready". */
  sha256: string;
  /** Entry document within the zip. Defaults to "index.html". */
  entry: string;
}

/**
 * An Issue as the device sees it — the verified, in-app representation. `id` is the sha256 of the
 * signed manifest payload; `sig`/`issuer` back the ✓+npub verification line. `bundle` is required.
 */
export interface Issue {
  id: string;
  /** Publication (issuer) public key, hex. Signature verified before honoring. */
  issuer: string;
  /** Unix seconds. Drives newest-first ordering (ties broken by id — see standSelection.ts). */
  publishedAt: number;
  label: string;
  title: string;
  dek?: string;
  /** Details-sheet blurb paragraphs ("From <issuer>"). NOT the issue's prose (that's in the bundle). */
  about?: string[];
  /** Issuer-DECLARED freeform chip, verbatim ("◷ 9 min" | "✷ interactive"). Never computed. */
  tag?: string;
  cover: Cover;
  transport: Transport;
  prominence?: Prominence;
  bundle: BundleRef;
  /** schnorr signature (hex) over the canonical manifest envelope. */
  sig: string;
}

/** A publication (issuer) the reader can subscribe to. */
export interface Publication {
  pubkey: string;
  name: string;
  about?: string;
  cadence: Cadence;
  transports: Transport[];
  /** Preferred relay/source hints (opaque here; consumed by the future transport source). */
  relays?: string[];
  /** Spine/accent colour for cover theming. */
  spine?: string;
}

/** Per-publication local subscription record (device-only, never uploaded). */
export interface Subscription {
  subscribed: boolean;
  pace: Pace;
}

/** How long downloaded issues are kept before the retention sweeper deletes them. */
export type RetentionPref = '1w' | '1m' | '6m' | '1y' | 'forever';

/** App-level newsstand preferences (device-only). */
export interface NewsstandPrefs {
  retention: RetentionPref;
  /** Background prefetch of new issues' bundles. Default on. */
  autodl: boolean;
  /** Hard rule: never touch a clearnet source even if onion is slow/down. */
  onionOnly: boolean;
  /** Local new-letter notifications (generated from sync results; never a push service). */
  notify: boolean;
  /** Boot straight into the newsstand instead of a community feed. */
  nsMode: boolean;
}

export const DEFAULT_PREFS: NewsstandPrefs = {
  retention: '1m',
  autodl: true,
  onionOnly: false,
  notify: true,
  nsMode: false,
};

/**
 * Download/verify status of an issue's bundle. Hold-to-open fires ONLY when 'ready' (§5 ready-gate).
 * Until then the stand shows the procedural cover with a "preparing" overlay — never a fetch.
 */
export type ReadyState = 'absent' | 'downloading' | 'verifying' | 'ready' | 'error';

export interface BundleProgress {
  state: ReadyState;
  /** 0..1 download fraction when known; undefined otherwise. */
  fraction?: number;
  /** Bytes received so far (for the preparing overlay). */
  received?: number;
  /** Human-facing error reason when state === 'error'. */
  error?: string;
}

/**
 * A retention tombstone kept after a filed issue's bundle is swept, so the archive grid can show
 * an "expired" card gracefully without re-downloading (BACKEND.md §5).
 */
export interface Tombstone {
  id: string;
  issuer: string;
  title: string;
  publishedAt: number;
  /** When the bundle was swept. */
  expiredAt: number;
}
