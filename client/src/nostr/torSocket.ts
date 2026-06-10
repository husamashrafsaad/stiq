/**
 * Tor-routed relay socket (PLAN.md Step 5).
 *
 * This is the ONE place a relay connection is created, and it is gated on a live Tor
 * circuit: requireTorTransport() throws when offline, so there is no way to obtain a
 * non-Tor connection. The actual SOCKS5-routed WebSocket needs a native socket (RN cannot
 * route a WS through a SOCKS proxy in JS alone), exposed as the `StiqSocket` native module
 * — finish it during the native build (see client/native/). Tests never call this; they
 * inject a FakeRelaySocket.
 */
import {NativeModules} from 'react-native';
import {requireTorTransport, type TorManager} from '../tor';
import {isOnionWsUrl} from '../util/onion';
import type {RelaySocket} from './socket';
import type {SocksProxy} from '../tor/types';

interface StiqSocketNativeModule {
  /** Open a WebSocket to `url` through the given SOCKS5 proxy; returns a socket handle. */
  open(url: string, socks: SocksProxy): RelaySocket;
}

function getNativeSocketModule(): StiqSocketNativeModule | undefined {
  return (NativeModules as {StiqSocket?: StiqSocketNativeModule}).StiqSocket;
}

/**
 * Build a relay socket that routes through Tor. Throws if Tor is not connected (no
 * clearnet fallback) or if the native socket module is not yet built.
 */
export function createTorRelaySocket(manager: TorManager, onionUrl: string): RelaySocket {
  const socks = requireTorTransport(manager); // throws when offline — Tor-only guarantee
  if (!isOnionWsUrl(onionUrl)) {
    throw new Error(`refusing non-onion relay URL: ${onionUrl}`);
  }
  const native = getNativeSocketModule();
  if (!native) {
    throw new Error('Tor-routed socket native module (StiqSocket) not installed; see client/native/');
  }
  return native.open(onionUrl, socks);
}
