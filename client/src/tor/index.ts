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
import {UnavailableTorBackend} from './backend.fake';
import {NativeTorBackend, getNativeTorModule} from './nativeBackend';

/**
 * Pick the real native backend if it is present, otherwise a backend that reports offline.
 * There is deliberately no clearnet backend to fall back to.
 */
export function createTorBackend(): TorBackend {
  const native = getNativeTorModule();
  return native ? new NativeTorBackend(native) : new UnavailableTorBackend();
}

export function createTorManager(options?: TorManagerOptions): TorManager {
  return new TorManager(createTorBackend(), options);
}
