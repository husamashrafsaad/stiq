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
export type {TorBackend} from './backend';

import {TorManager, type TorManagerOptions} from './TorManager';
import type {TorBackend} from './backend';
import {NativeTorBackend, getNativeTorModule} from './nativeBackend';
import {OrbotBackend} from './backend.orbot';

/**
 * Pick the real native backend if present, otherwise the Orbot backend.
 * Orbot VPN mode routes all device traffic through Tor transparently — no bundled
 * daemon needed. There is deliberately no clearnet backend to fall back to.
 */
export function createTorBackend(): TorBackend {
  const native = getNativeTorModule();
  return native ? new NativeTorBackend(native) : new OrbotBackend();
}

export function createTorManager(options?: TorManagerOptions): TorManager {
  return new TorManager(createTorBackend(), options);
}
