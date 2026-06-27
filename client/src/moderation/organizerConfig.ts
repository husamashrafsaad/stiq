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
import {nip19} from 'nostr-tools';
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
