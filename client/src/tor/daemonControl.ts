/**
 * The ONE place that answers "which native Tor daemon is live?" for calls that sit OFF the
 * {@link ./backend}.TorBackend seam.
 *
 * WHY THIS EXISTS: TorBackend covers start/stop/subscribe, but three things the app does to a
 * RUNNING daemon are not part of that contract — `newCircuit()` (NEWNYM, which the relay-retry path
 * depends on because onion rendezvous circuits are per-circuit flaky), and `setDormant()`/
 * `setActive()` (SIGNAL DORMANT/ACTIVE, so a backgrounded app idles the daemon instead of killing
 * and cold-restarting it). Those callers used to reach for `NativeModules.StiqTor` DIRECTLY.
 *
 * That was a live trap for the Arti migration. `createTorBackend()` honours USE_ARTI_BACKEND, but a
 * hardcoded `NativeModules.StiqTor` lookup does not — so flipping the flag would have left the
 * backend driving StiqArti while these calls resolved to `undefined` and **silently no-opped**:
 * NEWNYM would stop rotating dead circuits and background dormancy would stop signalling, both with
 * no error, no log, and no test failure. (artiBackend.ts's own header asserts these are "called
 * directly off NativeModules.StiqArti by their callers" — no caller ever did.)
 *
 * Routing every off-seam call through here makes the engine choice single-sourced with
 * createTorBackend(): one flag, one answer.
 *
 * NO CROSS-FALLBACK, deliberately. When Arti is selected but StiqArti is absent this returns
 * undefined rather than reaching back to StiqTor — mirroring createTorBackend(), which degrades to
 * UnavailableTorBackend in exactly that case. Signalling a daemon that the backend is not driving
 * would be worse than not signalling at all.
 */
import {NativeModules} from 'react-native';
import {USE_ARTI_BACKEND} from '../config';

/**
 * Direct controls on an already-running daemon. Every method is optional: a backend may implement
 * only some of them, and callers must tolerate absence (these are best-effort signals, never gates).
 */
export interface TorDaemonControl {
  /** NEWNYM — ask for fresh circuits. */
  newCircuit?: () => void;
  /** SIGNAL DORMANT — idle the daemon while backgrounded. */
  setDormant?: () => void;
  /** SIGNAL ACTIVE — wake it on resume. */
  setActive?: () => void;
  /** Local HTTP CONNECT tunnel port, for consumers that cannot speak SOCKS5. */
  getHttpTunnelPort?: () => Promise<number>;
}

/**
 * The active daemon's control surface, or undefined when it is not present.
 *
 * Read at CALL time (not module load) so it reflects whatever is linked into this binary, and so
 * tests can seed NativeModules per-case.
 */
export function getTorDaemonControl(): TorDaemonControl | undefined {
  const mods = NativeModules as {
    StiqTor?: TorDaemonControl;
    StiqArti?: TorDaemonControl;
  };
  return USE_ARTI_BACKEND ? mods.StiqArti : mods.StiqTor;
}
