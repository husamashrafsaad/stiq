/**
 * Organizer-signed moderation config (Phase A trust root).
 *
 * The organizer holds one Nostr key, baked into the community code as `organizerNpub`
 * (onboarding/community.ts). It publishes two NIP-78 app-data events (kind 30078),
 * addressable/replaceable by `d` tag:
 *   - d="stiq:moderators" → current moderator roster, one `p` tag per moderator pubkey.
 *   - d="stiq:limits"     → rate-limit policy (JSON content), mirrored by the relay.
 *
 * Clients honor these ONLY when signed by the organizer key, so granting/withdrawing a
 * moderator is just the organizer republishing the roster — no app rebuild. When no
 * organizer is configured (legacy v1 community), callers fall back to the build-time
 * MODERATOR_NPUBS list.
 */
import * as nip19 from 'nostr-tools/nip19';
import type {Event} from 'nostr-tools/pure';
import {Kind} from '../nostr/events';
import type {EventStore} from '../nostr/store';

export const ORGANIZER_D_MODERATORS = 'stiq:moderators';
export const ORGANIZER_D_LIMITS = 'stiq:limits';

/** Per-window caps. 0 / undefined = unlimited. */
export interface WindowLimits {
  daily?: number;
  weekly?: number;
  monthly?: number;
}

/** Rate-limit policy (mirrors the relay's ratelimit config). */
export interface Limits {
  posts?: WindowLimits;
  comments?: WindowLimits;
  channel?: WindowLimits;
  /** Global (community-wide) cap on DM gift wraps per minute. Per-user DM caps are infeasible
   * because gift wraps are ephemeral-signed (sender hidden by design). */
  dmGlobalPerMin?: number;
  /** When true, moderators are exempt from the per-user caps. */
  exemptModerators?: boolean;
  /** When true, the community permits NIP-A0 voice messages (organizer-gated). Default false. */
  allowVoice?: boolean;
}

/** Decode an organizer npub to its hex pubkey, or undefined when absent/malformed. */
export function organizerHex(organizerNpub: string | undefined): string | undefined {
  if (!organizerNpub) return undefined;
  try {
    const decoded = nip19.decode(organizerNpub);
    return decoded.type === 'npub' ? decoded.data : undefined;
  } catch {
    return undefined;
  }
}

/** The latest kind-30078 event with the given `d` tag signed by the organizer, or undefined. */
function latestConfig(store: EventStore, organizerHexPubkey: string, d: string): Event | undefined {
  let latest: Event | undefined;
  for (const ev of store.query({kinds: [Kind.AppData], authors: [organizerHexPubkey]})) {
    if (ev.tags.some(t => t[0] === 'd' && t[1] === d)) {
      if (!latest || ev.created_at > latest.created_at) latest = ev;
    }
  }
  return latest;
}

/**
 * Current moderator roster as npubs, from the organizer's latest stiq:moderators event.
 * Returns undefined when no organizer is configured or no roster has been published yet, so
 * the caller can fall back to the build-time list.
 */
export function currentModerators(
  store: EventStore,
  organizerNpub: string | undefined,
): readonly string[] | undefined {
  const hex = organizerHex(organizerNpub);
  if (!hex) return undefined;
  const ev = latestConfig(store, hex, ORGANIZER_D_MODERATORS);
  if (!ev) return undefined;
  const npubs: string[] = [];
  for (const t of ev.tags) {
    if (t[0] === 'p' && t[1]) {
      try {
        npubs.push(nip19.npubEncode(t[1]));
      } catch {
        // skip malformed pubkey
      }
    }
  }
  return npubs;
}

function num(v: unknown): number | undefined {
  return typeof v === 'number' && v >= 0 && Number.isFinite(v) ? v : undefined;
}

function parseWindow(v: unknown): WindowLimits | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const o = v as Record<string, unknown>;
  const w: WindowLimits = {daily: num(o.daily), weekly: num(o.weekly), monthly: num(o.monthly)};
  return w.daily || w.weekly || w.monthly ? w : undefined;
}

/**
 * Current rate-limit policy from the organizer's latest stiq:limits event, or undefined when
 * none is configured. Tolerant of partial / malformed JSON (returns what it can parse).
 */
export function currentLimits(
  store: EventStore,
  organizerNpub: string | undefined,
): Limits | undefined {
  const hex = organizerHex(organizerNpub);
  if (!hex) return undefined;
  const ev = latestConfig(store, hex, ORGANIZER_D_LIMITS);
  if (!ev) return undefined;
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(ev.content) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  return {
    posts: parseWindow(raw.posts),
    comments: parseWindow(raw.comments),
    channel: parseWindow(raw.channel),
    dmGlobalPerMin: num(raw.dm_global_per_min),
    exemptModerators: raw.exempt_moderators === true,
    allowVoice: raw.allow_voice === true,
  };
}

// ── Per-mod permissions, mod-action limits, governance, community config ────────
// Additional organizer kind-30078 docs, read on-demand (like limits). The dashboard publishes
// them; the relay hard-enforces gov + mod-limits; the client uses them for UX (gating mod
// buttons, pre-empting "limit reached", the announcement banner, etc.).

export const ORGANIZER_D_PERMISSIONS = 'stiq:permissions';
export const ORGANIZER_D_MOD_LIMITS = 'stiq:mod-limits';
export const ORGANIZER_D_GOV = 'stiq:gov';
export const ORGANIZER_D_COMMUNITY = 'stiq:community';

/** Granular per-moderator action scopes. */
export type ModScope =
  | 'hide-post'
  | 'hide-comment'
  | 'ban'
  | 'retag'
  | 'pin'
  | 'lock'
  | 'restore';
export const ALL_MOD_SCOPES: readonly ModScope[] = [
  'hide-post', 'hide-comment', 'ban', 'retag', 'pin', 'lock', 'restore',
];
export interface Permissions {
  /** Scopes granted to any moderator not explicitly listed. */
  default: ModScope[];
  /** Per-moderator (hex pubkey) scope overrides. */
  mods: Record<string, ModScope[]>;
}

function parseScopes(v: unknown): ModScope[] {
  if (!Array.isArray(v)) return [];
  return v.filter((s): s is ModScope => (ALL_MOD_SCOPES as readonly string[]).includes(s));
}

/** The organizer's per-mod permission doc, or undefined when none is published. */
export function currentPermissions(
  store: EventStore,
  organizerNpub: string | undefined,
): Permissions | undefined {
  const hex = organizerHex(organizerNpub);
  if (!hex) return undefined;
  const ev = latestConfig(store, hex, ORGANIZER_D_PERMISSIONS);
  if (!ev) return undefined;
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(ev.content) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  const modsRaw = (raw.mods && typeof raw.mods === 'object' ? raw.mods : {}) as Record<string, unknown>;
  const mods: Record<string, ModScope[]> = {};
  for (const [k, v] of Object.entries(modsRaw)) mods[k] = parseScopes(v);
  return {default: parseScopes(raw.def), mods};
}

/**
 * Scopes a moderator currently holds. When no permission doc is published, a moderator holds ALL
 * scopes (backward-compatible with the flat roster). The organizer always holds everything.
 */
export function scopesFor(pubkeyHex: string, perms: Permissions | undefined): readonly ModScope[] {
  if (!perms) return ALL_MOD_SCOPES;
  return perms.mods[pubkeyHex] ?? perms.default;
}

/** Per-action moderator rate caps (daily/weekly). 0 / absent = unlimited. */
export type ModActionLimits = Record<string, {daily?: number; weekly?: number}>;

export function currentModLimits(
  store: EventStore,
  organizerNpub: string | undefined,
): ModActionLimits | undefined {
  const hex = organizerHex(organizerNpub);
  if (!hex) return undefined;
  const ev = latestConfig(store, hex, ORGANIZER_D_MOD_LIMITS);
  if (!ev) return undefined;
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(ev.content) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  const out: ModActionLimits = {};
  for (const [action, w] of Object.entries(raw)) {
    if (w && typeof w === 'object') {
      const o = w as Record<string, unknown>;
      out[action] = {daily: num(o.d), weekly: num(o.w)};
    }
  }
  return out;
}

/** Governance knobs the relay also enforces (newcomer window + channel-create rule). */
export interface Governance {
  newcomerDays: number;
  newcomerNoLinks: boolean;
  newcomerNoChannels: boolean;
  channelCreate: 'any' | 'mods' | 'org';
}

export function currentGovernance(
  store: EventStore,
  organizerNpub: string | undefined,
): Governance | undefined {
  const hex = organizerHex(organizerNpub);
  if (!hex) return undefined;
  const ev = latestConfig(store, hex, ORGANIZER_D_GOV);
  if (!ev) return undefined;
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(ev.content) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  const cc = raw.cc === 'mods' || raw.cc === 'org' ? raw.cc : 'any';
  return {
    newcomerDays: num(raw.ncd) ?? 0,
    newcomerNoLinks: raw.nl === true,
    newcomerNoChannels: raw.nc === true,
    channelCreate: cc,
  };
}

/** Community identity + app defaults + the mod-log announcement banner. */
export interface CommunityConfig {
  name?: string;
  description?: string;
  icon?: string;
  accent?: string;
  defaultView?: 'list' | 'topics' | 'conversation';
  editWindowSec?: number;
  allowEdit?: boolean;
  allowDelete?: boolean;
  announcement?: {text: string; until?: number};
}

export function currentCommunityConfig(
  store: EventStore,
  organizerNpub: string | undefined,
): CommunityConfig | undefined {
  const hex = organizerHex(organizerNpub);
  if (!hex) return undefined;
  const ev = latestConfig(store, hex, ORGANIZER_D_COMMUNITY);
  if (!ev) return undefined;
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(ev.content) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
  const dv = raw.dv === 'topics' || raw.dv === 'conversation' || raw.dv === 'list' ? raw.dv : undefined;
  const annRaw = raw.ann && typeof raw.ann === 'object' ? (raw.ann as Record<string, unknown>) : undefined;
  const annText = annRaw ? str(annRaw.t) : undefined;
  return {
    name: str(raw.nm),
    description: str(raw.desc),
    icon: str(raw.icn),
    accent: str(raw.acc),
    defaultView: dv,
    editWindowSec: num(raw.ew),
    allowEdit: raw.ae === true,
    allowDelete: raw.ad === true,
    announcement: annText ? {text: annText, until: num((annRaw as Record<string, unknown>).u)} : undefined,
  };
}
