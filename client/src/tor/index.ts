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
export {TOR_MIN_SUPPORTED_VERSION, parseTorVersion, torVersionAtLeast} from './torVersion';
export {
  deriveOnionAuth,
  getActiveOnionAuth,
  setActiveOnionAuth,
  isValidAuthKeyBase32,
  onionHostOf,
  type OnionAuth,
} from './onionAuth';
export type {TorBackend} from './backend';

import {TorManager, type TorManagerOptions} from './TorManager';
import type {TorBackend} from './backend';
import {NativeTorBackend, getNativeTorModule} from './nativeBackend';
import {UnavailableTorBackend} from './backend.fake';

/**
 * Returns the real native Tor backend (StiqTor native module) when the module is linked,
 * otherwise an UnavailableTorBackend that immediately goes offline.  There is no clearnet
 * fallback — if the native module is absent the app surfaces an offline state.
 */
export function createTorBackend(): TorBackend {
  const native = getNativeTorModule();
  return native ? new NativeTorBackend(native) : new UnavailableTorBackend();
}

export function createTorManager(options?: TorManagerOptions): TorManager {
  return new TorManager(createTorBackend(), options);
}
