/**
 * Cross-driver guard for the single in-process Tor daemon.
 *
 * There are two Tor drivers: the FOREGROUND app (App.tsx — the latest connection-modes cascade) and
 * the BACKGROUND WorkManager sync (syncTask.ts — a separate, simpler driver). Both reach the SAME
 * native TorService, which runs tor in-process. If the background sync stops/starts Tor while the
 * foreground app owns a live circuit, the two race on the one daemon and tor's in-process re-init
 * trips the `hs_circuitmap` assertion (an abort), which is exactly what stalls onboarding.
 *
 * This module-level state is the deterministic guard. HeadlessJS shares the app's JS runtime while
 * the process is alive, so the state the foreground sets/tracks here IS visible to runBackgroundSync.
 * If the OS killed the app and WorkManager spun up a fresh headless JS context, both signals below
 * start at their "nobody owns Tor" defaults (correct — the foreground genuinely isn't running).
 *
 * CONTRACT: `foregroundOwnsTorNow()` is true ONLY while the foreground is both (a) mounted — its
 * Tor-owning effect is alive — AND (b) genuinely visible/active right now, per `AppState`. Sampling
 * (a) alone is wrong: App.tsx's bootstrap effect has an empty dep array, so it stays mounted (and
 * never calls `setForegroundOwnsTor(false)`) for the whole app-process lifetime, including while the
 * app sits backgrounded — that would suppress the headless sync exactly when it's supposed to run.
 * Tracking live `AppState` here (instead of sampling it once at task start) fixes that: the guard
 * flips false the instant the app leaves 'active', so a WorkManager wake while backgrounded is free
 * to bring Tor up itself.
 *
 * Background delivery is inherently BEST-EFFORT: Android's Doze/App-Standby/WorkManager throttling
 * can delay or skip a scheduled sync regardless of this guard. This module only arbitrates the ONE
 * shared daemon between the two drivers — it does not attempt to defeat those OS-level limits.
 */
import {AppState, type AppStateStatus} from 'react-native';

/** Whether App.tsx's Tor-owning effect is currently mounted (set at its mount, cleared at unmount). */
let foregroundEffectMounted = false;

/**
 * Live foreground/background state, updated on every `AppState` change — not sampled once. Seeded
 * from the current OS state at module load so a cold start that begins backgrounded isn't
 * mis-reported as foreground.
 */
let liveAppState: AppStateStatus = AppState.currentState;
AppState.addEventListener('change', next => {
  liveAppState = next;
});

/** The foreground app marks that its Tor-owning effect is mounted (see contract above). */
export function setForegroundOwnsTor(owns: boolean): void {
  foregroundEffectMounted = owns;
}

/** True only while the foreground app is genuinely active AND driving Tor — see contract above. */
export function foregroundOwnsTorNow(): boolean {
  return foregroundEffectMounted && liveAppState === 'active';
}
