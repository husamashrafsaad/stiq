/**
 * Tor-routed relay socket (PLAN.md Step 5).
 *
 * Requires the StiqTor native module to be linked (bundled Tor daemon). When the
 * daemon is connected, `requireTorTransport` returns a live SOCKS5 proxy, and
 * StiqSocket.open() tunnels the WebSocket through that proxy to the .onion relay.
 *
 * If the native StiqSocket module is absent (e.g. a plain Metro JS-only run), the
 * socket throws so the app surfaces an offline state rather than silently bypassing Tor.
 *
 * Tests never call this; they inject a FakeRelaySocket.
 */
import {NativeModules} from 'react-native';
import {requireTorTransport, type TorManager} from '../tor';
import {isOnionWsUrl} from '../util/onion';
import type {RelaySocket} from './socket';
import type {SocksProxy} from '../tor/types';

interface StiqSocketNativeModule {
  open(url: string, socks: SocksProxy): RelaySocket;
}

function getNativeSocketModule(): StiqSocketNativeModule | undefined {
  return (NativeModules as {StiqSocket?: StiqSocketNativeModule}).StiqSocket;
}

/**
 * Build a relay socket routed through Tor. Throws if Tor is not connected or if
 * the StiqSocket native module is not linked.
 */
export function createTorRelaySocket(manager: TorManager, onionUrl: string): RelaySocket {
  const socks = requireTorTransport(manager); // throws when offline — Tor-only guarantee
  if (!isOnionWsUrl(onionUrl)) {
    throw new Error(`refusing non-onion relay URL: ${onionUrl}`);
  }
  const native = getNativeSocketModule();
  if (!native) {
    throw new Error(
      'StiqSocket native module not linked — build the Android project to connect to the relay',
    );
  }
  return native.open(onionUrl, socks);
}
