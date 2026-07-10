/**
 * Notification preferences — the single decision authority for whether any notification (push or
 * live-derived list row) is allowed through.
 *
 * Mirrors the readState.ts / notifications.ts idiom: an in-memory mirror loaded once from
 * AsyncStorage, read synchronously thereafter, written back on every change. Persisted at
 * 'stiq.notif.prefs' as a single JSON blob (the whole NotificationPrefs shape) rather than
 * per-field keys, since prefs are always edited as one settings pane and read as one object.
 *
 * `getPrefs()` is deep-merged over DEFAULT_PREFS on load/save so a persisted blob from an older
 * build (missing a key this version added) still produces a fully-populated, safely-defaulted
 * NotificationPrefs — no `undefined` ever leaks into isNotifAllowed's checks.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

export type PostType = 'note' | 'article' | 'picture' | 'voice' | 'poll';
/** NIP-53 live-activity channel / NIP-29 group / broadcast (owner-only channel). */
export type ChannelType = 'channel' | 'group' | 'broadcast';

export interface NotificationPrefs {
  dms: {enabled: boolean; overrides: Record<string, 'always' | 'never'>};
  channels: {
    enabled: boolean;
    /** channelId -> on/off. Covers BOTH joined and merely-accessible (not-joined) channels. */
    perChannel: Record<string, boolean>;
    byType: {channel: boolean; group: boolean; broadcast: boolean};
  };
  postTypes: {note: boolean; article: boolean; picture: boolean; voice: boolean; poll: boolean};
  replies: boolean;
  /** Hide the actual name/handle in the notification title. Default FALSE — names are shown. */
  hideNamesOnLockscreen: boolean;
}

export const DEFAULT_PREFS: NotificationPrefs = {
  dms: {enabled: true, overrides: {}},
  channels: {enabled: true, perChannel: {}, byType: {channel: true, group: true, broadcast: true}},
  postTypes: {note: true, article: true, picture: true, voice: true, poll: true},
  replies: true,
  hideNamesOnLockscreen: false,
};

/** What isNotifAllowed judges. Built identically by the push composers and deriveNotifications. */
export type NotifDescriptor =
  | {kind: 'dm'; peer: string}
  | {kind: 'channel'; channelId: string; channelType: ChannelType; postType?: PostType}
  | {kind: 'reply'; postType?: PostType}
  /** A member's new public feed post (notification-center "Posts" source; no push composer). */
  | {kind: 'post'; postType?: PostType};

// ─── Persistence ──────────────────────────────────────────────────────────────

const PREFS_KEY = 'stiq.notif.prefs';

let _loaded = false;
let _prefs: NotificationPrefs = mergeWithDefaults(undefined);

/**
 * Deep-merge a (possibly partial or stale) persisted blob over DEFAULT_PREFS. Every leaf is
 * individually defaulted so a missing/malformed field never becomes `undefined` — a build that
 * adds a new pref key reads it as the default until the user actually changes it.
 */
function mergeWithDefaults(raw: unknown): NotificationPrefs {
  const p = (raw && typeof raw === 'object' ? raw : {}) as Partial<NotificationPrefs> & Record<string, unknown>;
  const dms = (p.dms ?? {}) as Partial<NotificationPrefs['dms']>;
  const channels = (p.channels ?? {}) as Partial<NotificationPrefs['channels']>;
  const byType = (channels.byType ?? {}) as Partial<NotificationPrefs['channels']['byType']>;
  const postTypes = (p.postTypes ?? {}) as Partial<NotificationPrefs['postTypes']>;

  return {
    dms: {
      enabled: typeof dms.enabled === 'boolean' ? dms.enabled : DEFAULT_PREFS.dms.enabled,
      overrides: {...DEFAULT_PREFS.dms.overrides, ...(dms.overrides ?? {})},
    },
    channels: {
      enabled: typeof channels.enabled === 'boolean' ? channels.enabled : DEFAULT_PREFS.channels.enabled,
      perChannel: {...DEFAULT_PREFS.channels.perChannel, ...(channels.perChannel ?? {})},
      byType: {
        channel: typeof byType.channel === 'boolean' ? byType.channel : DEFAULT_PREFS.channels.byType.channel,
        group: typeof byType.group === 'boolean' ? byType.group : DEFAULT_PREFS.channels.byType.group,
        broadcast: typeof byType.broadcast === 'boolean' ? byType.broadcast : DEFAULT_PREFS.channels.byType.broadcast,
      },
    },
    postTypes: {
      note: typeof postTypes.note === 'boolean' ? postTypes.note : DEFAULT_PREFS.postTypes.note,
      article: typeof postTypes.article === 'boolean' ? postTypes.article : DEFAULT_PREFS.postTypes.article,
      picture: typeof postTypes.picture === 'boolean' ? postTypes.picture : DEFAULT_PREFS.postTypes.picture,
      voice: typeof postTypes.voice === 'boolean' ? postTypes.voice : DEFAULT_PREFS.postTypes.voice,
      poll: typeof postTypes.poll === 'boolean' ? postTypes.poll : DEFAULT_PREFS.postTypes.poll,
    },
    replies: typeof p.replies === 'boolean' ? p.replies : DEFAULT_PREFS.replies,
    hideNamesOnLockscreen:
      typeof p.hideNamesOnLockscreen === 'boolean' ? p.hideNamesOnLockscreen : DEFAULT_PREFS.hideNamesOnLockscreen,
  };
}

/** Load persisted prefs into memory once. Safe to await repeatedly. */
export async function ensurePrefsLoaded(): Promise<void> {
  if (_loaded) return;
  _loaded = true;
  try {
    const raw = await AsyncStorage.getItem(PREFS_KEY);
    if (raw) _prefs = mergeWithDefaults(JSON.parse(raw));
  } catch { /* defaults are fine */ }
}

/** Current prefs, deep-merged over DEFAULT_PREFS. Synchronous — call after ensurePrefsLoaded(). */
export function getPrefs(): NotificationPrefs {
  return _prefs;
}

/** Load (if needed) and return the current prefs. */
export async function loadPrefs(): Promise<NotificationPrefs> {
  await ensurePrefsLoaded();
  return _prefs;
}

/** Persist new prefs and update the in-memory mirror immediately (so getPrefs() reflects it). */
export async function savePrefs(next: NotificationPrefs): Promise<void> {
  _loaded = true;
  _prefs = mergeWithDefaults(next);
  try {
    await AsyncStorage.setItem(PREFS_KEY, JSON.stringify(_prefs));
  } catch { /* best effort — mirror already updated, matches readState.ts */ }
}

// ─── Decision authority ───────────────────────────────────────────────────────

/**
 * SOLE authority for "should this fire?". Pure — no I/O, no reads of live prefs state. Used by
 * BOTH the push-generation path (notifications.ts composers) and the live-derived list
 * (AppRuntime.deriveNotifications).
 */
export function isNotifAllowed(prefs: NotificationPrefs, d: NotifDescriptor): boolean {
  switch (d.kind) {
    case 'dm': {
      const override = prefs.dms.overrides[d.peer];
      if (override === 'never') return false;
      if (override === 'always') return true;
      return prefs.dms.enabled;
    }
    case 'channel': {
      if (!prefs.channels.enabled) return false;
      if (!prefs.channels.byType[d.channelType]) return false;
      if (prefs.channels.perChannel[d.channelId] === false) return false;
      if (d.postType && !prefs.postTypes[d.postType]) return false;
      return true;
    }
    case 'reply': {
      if (!prefs.replies) return false;
      if (d.postType && !prefs.postTypes[d.postType]) return false;
      return true;
    }
    case 'post': {
      // The "Post types" toggles are the gate for the public-posts source (as well as refining
      // channel/reply descriptors above): switch a type off and members' posts of that type stop
      // listing in the center.
      if (d.postType && !prefs.postTypes[d.postType]) return false;
      return true;
    }
  }
}

/**
 * Whether the notification title should anonymize the sender/author. dm/reply follow the
 * lockscreen pref; channel titles never carry a personal name (just the channel name), so they
 * are never hidden.
 */
export function isNameHidden(prefs: NotificationPrefs, kind: 'dm' | 'channel' | 'reply'): boolean {
  if (kind === 'channel') return false;
  return prefs.hideNamesOnLockscreen;
}
