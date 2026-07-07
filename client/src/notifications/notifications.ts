/**
 * Local notification layer for Stiq.
 *
 * Provider pattern: the actual delivery mechanism (e.g. @notifee/react-native) is injected
 * at startup via setNotificationProvider(). If no provider is registered the module is a
 * complete no-op, so the rest of the codebase can import and call freely without knowing
 * whether the native lib is present.
 *
 * Three notification types:
 *   dm      — new DM from a peer
 *   channel — new broadcast in a followed channel
 *   comment — new reply to the user's own post
 *
 * Mute: any source ID can be silenced. Muted sources and per-source high-water marks are
 * persisted in AsyncStorage so they survive restarts.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

// ─── Provider ─────────────────────────────────────────────────────────────────

/**
 * Called by the notification backend (e.g. @notifee wrapper in App.tsx).
 * title, body, channelId maps to the Android notification channel.
 */
export type NotifyFn = (title: string, body: string, channelId: string) => Promise<void>;

let _provider: NotifyFn | null = null;

/** Register the delivery backend. Safe to call multiple times (last write wins). */
export function setNotificationProvider(fn: NotifyFn): void {
  _provider = fn;
}

// ─── Persistence ──────────────────────────────────────────────────────────────

const MUTE_KEY = 'stiq.notif.muted';
const HWM_KEY  = 'stiq.notif.hwm';

let _loaded = false;
const _muteSet = new Set<string>();
const _hwmMap  = new Map<string, number>();

async function ensureLoaded(): Promise<void> {
  if (_loaded) return;
  _loaded = true;
  try {
    const m = await AsyncStorage.getItem(MUTE_KEY);
    if (m) {
      for (const id of JSON.parse(m) as string[]) {
        _muteSet.add(id);
      }
    }
    const h = await AsyncStorage.getItem(HWM_KEY);
    if (h) {
      for (const [k, v] of Object.entries(JSON.parse(h) as Record<string, number>)) {
        _hwmMap.set(k, v);
      }
    }
  } catch { /* ignore — fresh state is fine */ }
}

async function saveHwm(): Promise<void> {
  const obj: Record<string, number> = {};
  for (const [k, v] of _hwmMap) { obj[k] = v; }
  await AsyncStorage.setItem(HWM_KEY, JSON.stringify(obj));
}

// ─── Mute API ─────────────────────────────────────────────────────────────────

export async function muteSource(id: string): Promise<void> {
  await ensureLoaded();
  const already = _muteSet.has(id);
  _muteSet.add(id);
  try {
    await AsyncStorage.setItem(MUTE_KEY, JSON.stringify([..._muteSet]));
  } catch (err) {
    // Revert the in-memory mutation so callers observe the pre-toggle state, then rethrow so a
    // failed write is never silently treated as success (the fire-and-forget bug this guards against).
    if (!already) _muteSet.delete(id);
    throw err;
  }
}

export async function unmuteSource(id: string): Promise<void> {
  await ensureLoaded();
  const wasMuted = _muteSet.has(id);
  _muteSet.delete(id);
  try {
    await AsyncStorage.setItem(MUTE_KEY, JSON.stringify([..._muteSet]));
  } catch (err) {
    if (wasMuted) _muteSet.add(id);
    throw err;
  }
}

export async function isSourceMuted(id: string): Promise<boolean> {
  await ensureLoaded();
  return _muteSet.has(id);
}

/** Toggle mute for a source. Returns the new mute state. */
export async function toggleMute(id: string): Promise<boolean> {
  const muted = await isSourceMuted(id);
  if (muted) {
    await unmuteSource(id);
    return false;
  } else {
    await muteSource(id);
    return true;
  }
}

// ─── Trigger helpers ──────────────────────────────────────────────────────────

/**
 * Notify about a new incoming DM from a peer.
 * peerPubkey is used as the mute/HWM key — mute a peer to silence their DMs.
 */
export async function notifyDm(
  peerPubkey: string,
  displayName: string,
  preview: string,
  ts: number,
): Promise<void> {
  if (!_provider) return;
  await ensureLoaded();
  const key = `dm:${peerPubkey}`;
  if (ts <= (_hwmMap.get(key) ?? 0)) return;
  if (_muteSet.has(key)) return;
  _hwmMap.set(key, ts);
  await saveHwm();
  await _provider(`Message from ${displayName}`, preview.slice(0, 80), 'dm');
}

/**
 * Notify about a new channel broadcast.
 * channelId is used as the mute/HWM key — mute a channel to silence it.
 */
export async function notifyChannel(
  channelId: string,
  channelName: string,
  preview: string,
  ts: number,
): Promise<void> {
  if (!_provider) return;
  await ensureLoaded();
  const key = `ch:${channelId}`;
  if (ts <= (_hwmMap.get(key) ?? 0)) return;
  if (_muteSet.has(key)) return;
  _hwmMap.set(key, ts);
  await saveHwm();
  await _provider(`#${channelName}`, preview.slice(0, 80), 'channel');
}

/**
 * Notify about a new comment on the user's own post.
 * postId is used as the HWM key. Use 'comments' as the mute key to silence all replies.
 */
export async function notifyComment(
  postId: string,
  displayName: string,
  preview: string,
  ts: number,
): Promise<void> {
  if (!_provider) return;
  await ensureLoaded();
  const key = `co:${postId}`;
  if (ts <= (_hwmMap.get(key) ?? 0)) return;
  if (_muteSet.has('comments')) return;
  _hwmMap.set(key, ts);
  await saveHwm();
  await _provider(`${displayName} replied`, preview.slice(0, 80), 'comment');
}

/** Mute ID for a DM peer conversation. */
export const dmMuteId  = (peerPubkey: string): string => `dm:${peerPubkey}`;
/** Mute ID for a channel's broadcasts. */
export const chMuteId  = (channelId:  string): string => `ch:${channelId}`;
/** Mute ID for all comment replies. */
export const allCommentsMuteId = 'comments';
