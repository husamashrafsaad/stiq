/**
 * Duck-typed JS wrappers for the native Tor dormancy transitions (T4).
 *
 * `torDormant()` / `torActive()` issue SIGNAL DORMANT / SIGNAL ACTIVE to the running daemon over
 * its control socket via the native `StiqTor.setDormant()` / `setActive()` @ReactMethods, so a
 * backgrounded app can idle Tor into a low-power dormant state (and wake it on resume) instead of
 * force-killing and cold-restarting the daemon.
 *
 * Like `requestNewTorCircuit` (App.tsx) and `newCircuit`, these live OFF the TorBackend interface:
 * they are direct one-shot native calls, NOT part of the manager's state machine, so TorManager
 * stays a pure, jest-tested transport authority with no new event kind or ConnectionState. They are
 * an importable, testable module (rather than an inline App.tsx closure) so the call-through and the
 * absent-native no-op are unit-tested without mocking react-native's NativeModules.
 *
 * Both no-op silently when the native module — or the specific method — is absent (non-Android build
 * or jest), and never throw.
 */
import {NativeModules} from 'react-native';

/** The subset of the native StiqTor module these wrappers touch. Both methods are optional so an
 *  older native build (or the absent module on non-Android/jest) is handled by the no-op path. */
interface StiqTorDormancy {
  setDormant?: () => void;
  setActive?: () => void;
}

/** Put the running Tor daemon into its low-power dormant state (SIGNAL DORMANT). No-op when the
 *  native module or method is absent; never throws. */
export function torDormant(
  native: StiqTorDormancy | undefined = (NativeModules as {StiqTor?: StiqTorDormancy}).StiqTor,
): void {
  try {
    native?.setDormant?.();
  } catch {
    // native module absent (non-Android build) or the call failed — ignore
  }
}

/** Wake the running Tor daemon back to an active session (SIGNAL ACTIVE). No-op when the native
 *  module or method is absent; never throws. */
export function torActive(
  native: StiqTorDormancy | undefined = (NativeModules as {StiqTor?: StiqTorDormancy}).StiqTor,
): void {
  try {
    native?.setActive?.();
  } catch {
    // native module absent (non-Android build) or the call failed — ignore
  }
}
