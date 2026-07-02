/**
 * User-chosen EXTERNAL browser for the "Open in my browser" hand-off.
 *
 * STIQ's in-app browser (SafeWebView) renders links over Tor. When the user chooses to hand a link
 * off to a real external browser instead, this is the target they picked. The value is a launch id:
 *   - Android: an application package name (e.g. "org.torproject.torbrowser", "com.brave.browser").
 *   - iOS:     a URL-scheme id we know how to open (e.g. "onionbrowser").
 * Empty means "no preference set yet" (the hand-off shows the install/choose sheet).
 *
 * A Tor browser, when installed, always overrides this choice (resolved at hand-off time in
 * SafeWebView) — the setting only governs the fallback when no Tor browser is present.
 *
 * Same shape as [[../media/mediaSettings]]: a persisted value (SecureStorage) mirrored into a
 * module-level accessor so SafeWebView (mounted at the app root) can read it synchronously without
 * prop-drilling.
 */
import type {SecureStorage} from '../keys/keystore';

const PREFERRED_KEY = 'stiq.browser.preferred';

// Live value, read synchronously by SafeWebView. Empty until the user picks one.
let currentPreferred = '';

/** The external-browser launch id in effect right now ('' = none chosen). */
export function getPreferredBrowser(): string {
  return currentPreferred;
}

/** Set the in-memory value only (no persistence). For the store and tests. */
export function setPreferredBrowserRuntime(id: string): void {
  currentPreferred = id.trim();
}

/**
 * Persistent store for the user's preferred external browser. Owned by AppRuntime; loaded at init()
 * and updated when the user picks a browser in Settings.
 */
export class BrowserSettingsStore {
  constructor(private readonly storage: SecureStorage | null) {}

  /** Load the persisted preference into the live accessor (empty when unset). */
  async load(): Promise<void> {
    if (!this.storage) {
      setPreferredBrowserRuntime('');
      return;
    }
    try {
      const saved = await this.storage.getItem(PREFERRED_KEY);
      setPreferredBrowserRuntime(saved ?? '');
    } catch {
      setPreferredBrowserRuntime('');
    }
  }

  getPreferred(): string {
    return getPreferredBrowser();
  }

  /** Apply to the live accessor and persist. */
  async setPreferred(id: string): Promise<void> {
    const v = id.trim();
    setPreferredBrowserRuntime(v);
    await this.storage?.setItem(PREFERRED_KEY, v);
  }
}
