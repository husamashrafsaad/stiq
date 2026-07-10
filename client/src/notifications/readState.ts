/**
 * Per-source read state — drives the unread-count bubbles on the Channels list.
 *
 * Distinct from the notification high-water marks in notifications.ts: those advance whenever a
 * local notification *fires* (and only when a provider is registered). This tracks when the user
 * actually *opened* a conversation, so "unread" means "messages newer than the last time you looked",
 * independent of whether notifications are enabled.
 *
 * Source IDs reuse the notification key scheme so a row can be addressed consistently:
 *   dm:<peerPubkey> · ch:<channelId> · grp:<groupId>
 *
 * The last-seen map is mirrored in memory after the first load so the list can read it
 * synchronously while it renders; writes persist to AsyncStorage.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

const SEEN_KEY = 'stiq.read.seen';

let _loaded = false;
const _seen = new Map<string, number>();

/** Source-id builders (mirror notifications.ts mute/HWM keys). */
export const dmSeenId  = (peerPubkey: string): string => `dm:${peerPubkey}`;
export const chSeenId  = (channelId:  string): string => `ch:${channelId}`;
export const grpSeenId = (groupId:    string): string => `grp:${groupId}`;

/** Load persisted read state into memory once. Safe to await repeatedly. */
export async function ensureReadStateLoaded(): Promise<void> {
  if (_loaded) return;
  _loaded = true;
  try {
    const raw = await AsyncStorage.getItem(SEEN_KEY);
    if (raw) {
      for (const [k, v] of Object.entries(JSON.parse(raw) as Record<string, number>)) {
        _seen.set(k, v);
      }
    }
  } catch { /* fresh state is fine */ }
}

/** Last-seen unix-seconds for a source (0 if never opened). Synchronous — call after load. */
export function lastSeen(sourceId: string): number {
  return _seen.get(sourceId) ?? 0;
}

/**
 * Mark a source seen up to `ts` (its newest message's created_at). Monotonic — never moves
 * backwards. Returns true if the high-water mark advanced (so the caller can refresh the badge).
 */
export async function markSeen(sourceId: string, ts: number): Promise<boolean> {
  await ensureReadStateLoaded();
  if (ts <= (_seen.get(sourceId) ?? 0)) return false;
  _seen.set(sourceId, ts);
  const obj: Record<string, number> = {};
  for (const [k, v] of _seen) obj[k] = v;
  try { await AsyncStorage.setItem(SEEN_KEY, JSON.stringify(obj)); } catch { /* best effort */ }
  return true;
}

/**
 * Unread count for a source: messages newer than last-seen, excluding the viewer's own.
 * `msgs` is the source's message list (any order); `selfPubkey` is omitted from the count.
 */
export function unreadCount(
  sourceId: string,
  msgs: ReadonlyArray<{created_at: number; pubkey: string}>,
  selfPubkey?: string | null,
): number {
  const since = lastSeen(sourceId);
  let n = 0;
  for (const m of msgs) {
    if (m.created_at > since && m.pubkey !== selfPubkey) n++;
  }
  return n;
}

// ─── Notification-center "last opened" watermark ───────────────────────────────
//
// Single lightweight timestamp driving the bell's unread DOT (not a count). Distinct from the
// per-source `_seen` map above: this is ONE global watermark for the whole live-derived
// notification list, bumped only when the user opens the notification center itself.

const NOTIF_OPENED_KEY = 'stiq.notif.opened';

let _notifOpenedLoaded = false;
let _notifOpened = 0;

/** Load the persisted watermark into memory once. Safe to await repeatedly. */
export async function ensureNotifOpenedLoaded(): Promise<void> {
  if (_notifOpenedLoaded) return;
  _notifOpenedLoaded = true;
  try {
    const raw = await AsyncStorage.getItem(NOTIF_OPENED_KEY);
    if (raw != null) {
      const n = Number(raw);
      if (!Number.isNaN(n)) _notifOpened = n;
    }
  } catch { /* fresh state is fine */ }
}

/** Unix-seconds the notification center was last opened (0 if never). Synchronous — call after load. */
export function notifLastOpened(): number {
  return _notifOpened;
}

/** Mark the notification center opened up to `ts`. Monotonic — never moves backwards. */
export async function markNotifOpened(ts: number): Promise<void> {
  await ensureNotifOpenedLoaded();
  if (ts <= _notifOpened) return;
  _notifOpened = ts;
  try { await AsyncStorage.setItem(NOTIF_OPENED_KEY, String(ts)); } catch { /* best effort */ }
}
