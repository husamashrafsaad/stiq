/**
 * App-level safe-link opener.
 *
 * SafeWebView is a full-screen <Modal>. Rendering it INSIDE a screen that is itself a <Modal>
 * (channels, group views, sheets) nests a Modal inside a Modal — which Android silently fails to
 * present (the window is created but never gains focus, so "Open link" appeared to do nothing).
 *
 * So links are never opened by rendering SafeWebView locally. Instead any component calls
 * openSafeLink(url); a SINGLE <SafeLinkHost/> mounted at the app root (a sibling of AppShell, never
 * nested) renders the one SafeWebView. This mirrors the setMediaService / RemovalSheet-at-root
 * patterns already used in this app for exactly this reason.
 */
type Listener = (url: string | null) => void;

let listener: Listener | null = null;
let queued: string | null = null;

/** Register the single app-root host. Called by <SafeLinkHost/> on mount (null on unmount). */
export function registerSafeLinkHost(l: Listener | null): void {
  listener = l;
  if (l && queued) {
    const u = queued;
    queued = null;
    l(u);
  }
}

/**
 * Open a URL in the in-app private browser. Safe to call from anywhere in the tree — including
 * from inside another Modal. If the host isn't mounted yet the request is queued and opens as
 * soon as it registers.
 */
export function openSafeLink(url: string): void {
  if (listener) {
    listener(url);
  } else {
    queued = url;
  }
}
