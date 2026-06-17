/**
 * Tor-routed relay socket (PLAN.md Step 5).
 *
 * Gated on a live Tor circuit so there is no clearnet fallback. Two modes:
 *
 *   1. StiqSocket native module present (bundled Tor daemon, future): explicit SOCKS5
 *      proxying via the native module — full control over the circuit.
 *
 *   2. StiqSocket absent (Orbot VPN mode, current): Orbot routes ALL device traffic
 *      through Tor at the OS level, so a standard WebSocket to a .onion address works
 *      without any explicit SOCKS5 config in JS.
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

/** Wraps the standard RN WebSocket to match the RelaySocket interface (Orbot path). */
function wrapWebSocket(url: string): RelaySocket {
  const ws = new WebSocket(url);
  return {
    send: (data: string) => ws.send(data),
    onMessage: (cb: (data: string) => void) => {
      ws.onmessage = (e) => cb(typeof e.data === 'string' ? e.data : String(e.data));
    },
    onOpen: (cb: () => void) => {
      ws.onopen = () => cb();
    },
    onClose: (cb: () => void) => {
      ws.onclose = () => cb();
    },
    close: () => ws.close(),
  };
}

/**
 * Build a relay socket routed through Tor. Throws if Tor is not connected.
 * Uses the StiqSocket native module when available; falls back to a standard
 * WebSocket when Orbot VPN mode is handling routing at the OS level.
 */
export function createTorRelaySocket(manager: TorManager, onionUrl: string): RelaySocket {
  const socks = requireTorTransport(manager); // throws when offline — Tor-only guarantee
  if (!isOnionWsUrl(onionUrl)) {
    throw new Error(`refusing non-onion relay URL: ${onionUrl}`);
  }
  const native = getNativeSocketModule();
  if (native) {
    return native.open(onionUrl, socks);
  }
  // Orbot VPN mode: OS-level Tor routing — standard WebSocket reaches .onion addresses.
  return wrapWebSocket(onionUrl);
}
