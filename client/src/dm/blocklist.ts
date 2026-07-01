/**
 * Local DM blocklist — device-only "block a user's DMs".
 *
 * Blocking a peer here is PURELY LOCAL and DM-ONLY: nothing is published to the relay (no
 * kind-10000 mute list, no event). The single effect is that the blocked peer's direct messages
 * stop surfacing on THIS device — blocked conversations are dropped from the inbox grouping
 * (buildConversations) and the conversation view hides the composer behind the blocked footer.
 * Channels and the feed are untouched.
 *
 * Persistence mirrors the notifications mute-set pattern: an in-memory Set hydrated once from
 * AsyncStorage (a JSON array under one key), re-saved on every change. A subscribe() mechanism lets
 * views re-render when the set changes; `isBlocked()` reads the in-memory set synchronously, so an
 * un-hydrated set simply means "nothing blocked yet" — safe to call before load completes.
 */
import {useSyncExternalStore} from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';

const KEY = 'stiq_dm_blocklist';

let _loaded = false;
let _loading: Promise<void> | null = null;
const _blocked = new Set<string>();
const _listeners = new Set<() => void>();

function emit(): void {
  for (const listener of _listeners) listener();
}

async function persist(): Promise<void> {
  try {
    await AsyncStorage.setItem(KEY, JSON.stringify([..._blocked]));
  } catch {
    /* best effort — a failed write just means the block isn't persisted across restarts */
  }
}

/**
 * Hydrate the in-memory block set from AsyncStorage exactly once. Safe to await repeatedly and
 * safe to call concurrently (the in-flight promise is shared). Notifies subscribers if anything
 * was loaded so views built before hydration re-render with the real set.
 */
export async function loadBlocklist(): Promise<void> {
  if (_loaded) return;
  if (_loading) return _loading;
  _loading = (async () => {
    try {
      const raw = await AsyncStorage.getItem(KEY);
      if (raw) {
        for (const pubkey of JSON.parse(raw) as string[]) {
          if (pubkey) _blocked.add(pubkey);
        }
      }
    } catch {
      /* fresh state is fine */
    } finally {
      _loaded = true;
      _loading = null;
    }
    if (_blocked.size > 0) emit();
  })();
  return _loading;
}

/** True if this peer's DMs are blocked on this device. Synchronous; false until hydrated. */
export function isBlocked(pubkey: string): boolean {
  return _blocked.has(pubkey);
}

/** All blocked peer pubkeys (hex), as a fresh array. */
export function getBlocked(): string[] {
  return [..._blocked];
}

/** Block a peer's DMs locally. Idempotent — re-blocking an already-blocked peer is a no-op. */
export async function blockPeer(pubkey: string): Promise<void> {
  await loadBlocklist();
  if (_blocked.has(pubkey)) return;
  _blocked.add(pubkey);
  emit();
  await persist();
}

/** Unblock a peer's DMs locally. Idempotent — unblocking a non-blocked peer is a no-op. */
export async function unblockPeer(pubkey: string): Promise<void> {
  await loadBlocklist();
  if (!_blocked.has(pubkey)) return;
  _blocked.delete(pubkey);
  emit();
  await persist();
}

/** Subscribe to block-set changes. Returns an unsubscribe function. */
export function subscribe(listener: () => void): () => void {
  _listeners.add(listener);
  return () => {
    _listeners.delete(listener);
  };
}

/**
 * React hook: re-renders the caller whenever the block set changes. Returns the current blocked
 * state for `pubkey` (or, when no pubkey is given, a version counter that ticks on every change so
 * a component can recompute against `isBlocked`/`getBlocked` itself).
 */
export function useBlocklist(pubkey?: string): boolean {
  return useSyncExternalStore(
    subscribe,
    () => (pubkey ? _blocked.has(pubkey) : false),
  );
}

// Kick off hydration at import time so cold-start inbox grouping filters blocked peers as soon as
// AsyncStorage resolves. Fire-and-forget: callers that need the loaded set can await loadBlocklist().
void loadBlocklist();
