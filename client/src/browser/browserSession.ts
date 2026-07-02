/**
 * Browser memory window — the in-app browser (SafeWebView) keeps cookies/logins across tabs for a
 * short window of activity, then forgets everything and rotates its Tor exit identity.
 *
 * Replaces the old "3-hour rule" (which was actually the password-vault session). The window is a
 * sliding inactivity window keyed off the last time a link was opened: within the window the browser
 * reuses its cookie jar (so a site stays logged in); once more than BROWSER_WINDOW_MS has elapsed
 * since the last open, the next open ROLLS OVER — the caller wipes on-device browsing data
 * (browserData.clearBrowsingData) and requests a fresh Tor circuit (browserData.rotateBrowserIdentity).
 *
 * The decision (`shouldRollover`) is pure and unit-tested; persistence is mirrored into a module
 * accessor so SafeWebView (mounted at the app root) can call it synchronously, same as mediaService.
 */
import type {SecureStorage} from '../keys/keystore';

/** How long the browser remembers between opens before it wipes + rotates identity. */
export const BROWSER_WINDOW_MS = 60 * 60 * 1000; // 1 hour

const LAST_USED_KEY = 'stiq.browser.lastUsedAt';

let lastUsedAt = 0; // epoch ms of the last open (0 = never / fresh)
let storageRef: SecureStorage | null = null;

/**
 * Pure rollover test: has the window lapsed? True when there is no prior window (fresh install /
 * post-wipe) or the gap since the last open exceeds the window length.
 */
export function shouldRollover(
  lastAt: number,
  now: number,
  windowMs: number = BROWSER_WINDOW_MS,
): boolean {
  return lastAt <= 0 || now - lastAt > windowMs;
}

/**
 * Record a browser open and report whether this open starts a NEW window (rollover). Updates the
 * last-used timestamp (in memory + persisted) so subsequent opens within the window do not roll over.
 */
export function noteBrowserOpen(now: number): {rollover: boolean} {
  const rollover = shouldRollover(lastUsedAt, now);
  lastUsedAt = now;
  void storageRef?.setItem(LAST_USED_KEY, String(now)).catch(() => undefined);
  return {rollover};
}

/** Start the window fresh at `now` (used right after a manual wipe / identity reset). */
export function resetBrowserWindow(now: number): void {
  lastUsedAt = now;
  void storageRef?.setItem(LAST_USED_KEY, String(now)).catch(() => undefined);
}

/** Set the in-memory timestamp only (no persistence). For tests. */
export function setLastUsedAtRuntime(v: number): void {
  lastUsedAt = v;
}

/** The last-open timestamp in memory. For tests/diagnostics. */
export function getLastUsedAt(): number {
  return lastUsedAt;
}

/**
 * Persistent store for the browser window's last-used timestamp. Owned by AppRuntime; loaded at
 * init() so a relaunch continues (or rolls over) the same window.
 */
export class BrowserSessionStore {
  constructor(private readonly storage: SecureStorage | null) {}

  async load(): Promise<void> {
    storageRef = this.storage;
    if (!this.storage) {
      lastUsedAt = 0;
      return;
    }
    try {
      const v = await this.storage.getItem(LAST_USED_KEY);
      const n = v ? Number.parseInt(v, 10) : 0;
      lastUsedAt = Number.isFinite(n) && n > 0 ? n : 0;
    } catch {
      lastUsedAt = 0;
    }
  }
}
