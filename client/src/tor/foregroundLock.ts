/**
 * Cross-driver guard for the single in-process Tor daemon.
 *
 * There are two Tor drivers: the FOREGROUND app (App.tsx — the latest connection-modes cascade) and
 * the BACKGROUND WorkManager sync (syncTask.ts — a separate, simpler driver). Both reach the SAME
 * native TorService, which runs tor in-process. If the background sync stops/starts Tor while the
 * foreground app owns a live circuit, the two race on the one daemon and tor's in-process re-init
 * trips the `hs_circuitmap` assertion (an abort), which is exactly what stalls onboarding.
 *
 * This module-level flag is the deterministic guard. HeadlessJS shares the app's JS runtime while
 * the process is alive, so the flag the foreground sets here IS visible to runBackgroundSync. If the
 * OS killed the app and WorkManager spun up a fresh headless JS context, the flag defaults to false
 * (correct — the foreground genuinely isn't running, so the background sync may own Tor).
 */
let foregroundOwnsTor = false;

/** The foreground app marks that it owns (and is actively driving) the native Tor daemon. */
export function setForegroundOwnsTor(owns: boolean): void {
  foregroundOwnsTor = owns;
}

/** True while the foreground app owns Tor — the background sync must not touch the daemon. */
export function foregroundOwnsTorNow(): boolean {
  return foregroundOwnsTor;
}
