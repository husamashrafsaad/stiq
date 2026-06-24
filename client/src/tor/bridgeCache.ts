/**
 * Last-working-bridge cache (PLAN.md — shorten Tor connection time).
 *
 * Persists the exact transport + bridge set that last bootstrapped successfully, so the next
 * launch can reconnect straight away instead of running the ~40s moat → CDN77 → GitHub fetch
 * cascade. Only sets that actually reached `connected` are saved; a warm attempt that fails
 * drops the cache so we never loop on dead bridges.
 *
 * Bridge lines are public addresses (not secrets), but we reuse the Keystore-backed secure
 * store because it's the app's persistent KV — nothing here needs AsyncStorage. The cache is
 * wiped on a duress reset along with the rest of secure storage.
 */
import type {SecureStorage} from '../keys/keystore';
import type {TransportType} from './types';

const CACHE_ITEM = 'stiq.tor.bridges';
/** Ignore caches older than this — rotated bridges go stale, and warm-fail→cold recovers. */
const MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * Sustainable fetched-bridge cache (separate from the last-working cache above).
 *
 * `saveCachedBridges` only records the ONE set that actually bootstrapped. But fetching fresh
 * bridges (moat → CDN77 → GitHub) is the fragile, network-dependent step — and WebTunnel bridges
 * in particular come ONLY from moat, which is often blocked on the very networks that need them.
 * So we also persist every freshly-fetched set per transport, with a shorter refresh TTL: a later
 * launch where moat is blocked can still reuse the WebTunnel/obfs4 bridges we fetched earlier
 * instead of being forced straight down to the bundled obfs4 pool. Refreshed opportunistically
 * once the TTL lapses.
 */
const FETCHED_PREFIX = 'stiq.tor.fetched.';
const FETCHED_MAX_AGE_MS = 24 * 60 * 60 * 1000;

interface FetchedEntry {
  bridgeLines: string[];
  savedAt: number;
}

/** Cached freshly-fetched bridges for a transport, or null if absent/expired/corrupt. */
export async function loadFetchedBridges(
  storage: SecureStorage,
  transport: TransportType,
): Promise<string[] | null> {
  try {
    const raw = await storage.getItem(FETCHED_PREFIX + transport);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as Partial<FetchedEntry>;
    if (
      !parsed ||
      !Array.isArray(parsed.bridgeLines) ||
      parsed.bridgeLines.length === 0 ||
      typeof parsed.savedAt !== 'number' ||
      Date.now() - parsed.savedAt > FETCHED_MAX_AGE_MS
    ) {
      return null;
    }
    return parsed.bridgeLines;
  } catch {
    return null;
  }
}

/** Persist a freshly-fetched bridge set for a transport. Best-effort; ignores empty sets. */
export async function saveFetchedBridges(
  storage: SecureStorage,
  transport: TransportType,
  bridgeLines: string[],
): Promise<void> {
  if (bridgeLines.length === 0) {
    return;
  }
  try {
    const payload: FetchedEntry = {bridgeLines, savedAt: Date.now()};
    await storage.setItem(FETCHED_PREFIX + transport, JSON.stringify(payload));
  } catch {
    // best effort
  }
}

export interface CachedBridges {
  transport: TransportType;
  bridgeLines: string[];
  savedAt: number;
}

/** The last bridge set that bootstrapped, or null when absent/expired/corrupt. */
export async function loadCachedBridges(
  storage: SecureStorage,
): Promise<CachedBridges | null> {
  try {
    const raw = await storage.getItem(CACHE_ITEM);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as Partial<CachedBridges>;
    if (
      !parsed ||
      typeof parsed.transport !== 'string' ||
      !Array.isArray(parsed.bridgeLines) ||
      // 'direct' is a valid cached mode with no bridges; every other transport needs ≥1.
      (parsed.transport !== 'direct' && parsed.bridgeLines.length === 0) ||
      typeof parsed.savedAt !== 'number'
    ) {
      return null;
    }
    if (Date.now() - parsed.savedAt > MAX_AGE_MS) {
      return null;
    }
    return {
      transport: parsed.transport as TransportType,
      bridgeLines: parsed.bridgeLines,
      savedAt: parsed.savedAt,
    };
  } catch {
    return null;
  }
}

/** Persist a transport + bridge set known to have bootstrapped. Best-effort. */
export async function saveCachedBridges(
  storage: SecureStorage,
  transport: TransportType,
  bridgeLines: string[],
): Promise<void> {
  // 'direct' has no bridges but is still worth caching as the preferred fast path.
  if (bridgeLines.length === 0 && transport !== 'direct') {
    return;
  }
  try {
    const payload: CachedBridges = {transport, bridgeLines, savedAt: Date.now()};
    await storage.setItem(CACHE_ITEM, JSON.stringify(payload));
  } catch {
    // best effort
  }
}

/** Drop the cache (e.g. when the cached bridges fail to connect). Best-effort. */
export async function clearCachedBridges(storage: SecureStorage): Promise<void> {
  try {
    await storage.removeItem(CACHE_ITEM);
  } catch {
    // best effort
  }
}
