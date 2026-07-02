/**
 * App-level safe-link opener.
 *
 * Any component opens a link by calling openSafeLink(url); a SINGLE <SafeLinkHost/> mounted once at
 * the app root (a sibling of AppShell) presents the one private browser.
 *
 * The host keeps its <Modal> PERMANENTLY MOUNTED and only toggles `visible`. On the old RN
 * architecture (Paper) each <Modal> is a separate Android Dialog window, and ReactModalHostView fires
 * the native Dialog.show ONLY on a false→true `visible` transition observed after the view is
 * attached; conditionally mounting the <Modal> element already-visible drops that show (the Dialog is
 * created but never shown), which is what made "Open link" silently do nothing. Mount-once-and-toggle
 * mirrors the always-mounted RemovalSheet/BanSheet host modals (and the setMediaService pattern).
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
