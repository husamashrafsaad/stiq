/**
 * Thin JS wrappers over the native browser-launcher + data natives (StiqWebProxy / StiqTor).
 *
 * Kept out of SafeWebView so the app root (SafeLinkHost) and Settings can share them, and separate
 * from SafeWebView's setProxy/clearProxy (which is Tor ROUTING, a different concern). All calls
 * fail soft: on a non-Android build or a missing method they no-op / return empty, never throw.
 */
import {NativeModules} from 'react-native';

/** An installed browser the user can hand a link off to. `id` = package (Android) / scheme (iOS). */
export interface InstalledBrowser {
  id: string;
  label: string;
}

interface WebProxyNative {
  clearBrowsingData?(): Promise<void>;
  listInstalledBrowsers?(): Promise<Array<{package: string; label: string}>>;
  isAppInstalled?(id: string): Promise<boolean>;
  openInApp?(url: string, id: string): Promise<boolean>;
}
interface TorNative {
  newCircuit?(): void;
}

function webProxy(): WebProxyNative | undefined {
  return (NativeModules as {StiqWebProxy?: WebProxyNative}).StiqWebProxy;
}
function torNative(): TorNative | undefined {
  return (NativeModules as {StiqTor?: TorNative}).StiqTor;
}

// Tor-capable browsers, by launch id. When one of these is installed it always wins the "Open in my
// browser" hand-off (the visit stays over Tor), overriding any non-Tor preference. Android packages
// + the iOS Onion Browser scheme id.
export const TOR_BROWSER_IDS = [
  'org.torproject.torbrowser',
  'org.torproject.torbrowser_alpha',
  'onionbrowser',
];

export function isTorBrowserId(id: string): boolean {
  return TOR_BROWSER_IDS.includes(id);
}

/** Wipe on-device browsing data (cookies + web storage + cache). Used at window rollover / reset. */
export async function clearBrowsingData(): Promise<void> {
  try {
    await webProxy()?.clearBrowsingData?.();
  } catch {
    /* native missing / non-Android — ignore */
  }
}

/** Ask Tor for a fresh circuit (new exit identity). Fire-and-forget; never throws. */
export function rotateBrowserIdentity(): void {
  try {
    torNative()?.newCircuit?.();
  } catch {
    /* native missing — ignore */
  }
}

/** List installed browsers (Android: any https-VIEW handler). Empty when unavailable. */
export async function listInstalledBrowsers(): Promise<InstalledBrowser[]> {
  try {
    const list = await webProxy()?.listInstalledBrowsers?.();
    return (list ?? []).map(b => ({id: b.package, label: b.label}));
  } catch {
    return [];
  }
}

/** Whether a specific browser (by launch id) is installed. */
export async function isBrowserInstalled(id: string): Promise<boolean> {
  if (!id) {
    return false;
  }
  try {
    return (await webProxy()?.isAppInstalled?.(id)) ?? false;
  } catch {
    return false;
  }
}

/** Launch a URL in a specific external browser. Resolves false if it couldn't be opened. */
export async function openInBrowser(url: string, id: string): Promise<boolean> {
  try {
    return (await webProxy()?.openInApp?.(url, id)) ?? false;
  } catch {
    return false;
  }
}

/** The first installed Tor browser id, or null. Drives the forced-Tor default at hand-off time. */
export async function installedTorBrowser(): Promise<string | null> {
  for (const id of TOR_BROWSER_IDS) {
    if (await isBrowserInstalled(id)) {
      return id;
    }
  }
  return null;
}
