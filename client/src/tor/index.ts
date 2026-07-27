/**
 * Public Tor transport API. The rest of the app obtains its only transport from here.
 */
export * from './types';
export {
  DEFAULT_TRANSPORT,
  defaultBridgeLines,
  buildTorrcBridgeLines,
  buildStartConfig,
} from './bridges';
export {TorManager, requireTorTransport, type TorManagerOptions} from './TorManager';
export {
  deriveOnionAuth,
  getActiveOnionAuth,
  setActiveOnionAuth,
  isValidAuthKeyBase32,
  onionHostOf,
  // The reachability-probe target (TorStartConfig.relayOnion). Published alongside
  // setActiveOnionAuth on community (re)activation — it must be set for PUBLIC communities too,
  // which carry no auth credential but do have a relay onion to probe.
  setActiveRelayOnion,
  getActiveRelayOnion,
  relayOnionHostOf,
  type OnionAuth,
} from './onionAuth';
export type {TorBackend} from './backend';
/**
 * Off-seam daemon controls (NEWNYM, dormancy). Exported from here so callers get the accessor
 * instead of reaching into `NativeModules.StiqArti` themselves — see ./daemonControl for why every
 * off-seam call is routed through that one chokepoint.
 */
export {getTorDaemonControl, type TorDaemonControl} from './daemonControl';

import {TorManager, type TorManagerOptions} from './TorManager';
import type {TorBackend} from './backend';
import {ArtiTorBackend, getArtiTorModule} from './artiBackend';
import {UnavailableTorBackend} from './backend.fake';

/**
 * Returns the Arti Tor backend (StiqArti native module) when the module is linked, otherwise an
 * UnavailableTorBackend that immediately goes offline. There is no clearnet fallback — if the
 * native module is absent (a build that didn't package the Arti .so, or jest/host) the app
 * surfaces an offline state (ALLOW_CLEARNET_FALLBACK stays false).
 *
 * Arti is the app's only embedded-Tor backend — the former C-tor/IPtProxy backend
 * (NativeTorBackend, StiqTorModule.kt) has been removed entirely, along with the
 * USE_ARTI_BACKEND flag that used to select between them.
 */
export function createTorBackend(): TorBackend {
  const arti = getArtiTorModule();
  return arti ? new ArtiTorBackend(arti) : new UnavailableTorBackend();
}

export function createTorManager(options?: TorManagerOptions): TorManager {
  return new TorManager(createTorBackend(), options);
}
