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
