/**
 * Tor-routed relay socket (PLAN.md Step 5).
 *
 * Wraps StiqSocketModule (native OkHttp WebSocket through Tor SOCKS5) in the RelaySocket
 * interface expected by RelayClient. The native module is event-based; this shim bridges
 * those events into the callback API RelayClient uses.
 *
 * If the native StiqSocket module is absent, throws — so the app surfaces an offline state
 * rather than silently bypassing Tor. Tests inject FakeRelaySocket instead.
 */
import {NativeEventEmitter, NativeModules, type NativeModule} from 'react-native';
import {requireTorTransport, type TorManager} from '../tor';
import {isOnionWsUrl} from '../util/onion';
import type {RelaySocket} from './socket';

interface StiqSocketNativeModule {
  connect(url: string, socksHost: string, socksPort: number): Promise<void>;
  send(message: string): Promise<void>;
  close(): Promise<void>;
}

type SocketEvent =
  | {type: 'open'}
  | {type: 'message'; data: string}
  | {type: 'error'; data: string}
  | {type: 'close'};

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

  const emitter = new NativeEventEmitter(native as unknown as NativeModule);
  let onMessageCb: ((data: string) => void) | undefined;
  let onOpenCb: (() => void) | undefined;
  let onCloseCb: (() => void) | undefined;

  // Buffer messages sent before the WebSocket handshake completes.
  let isOpen = false;
  const sendQueue: string[] = [];

  const sub = emitter.addListener('StiqSocket', (event: SocketEvent) => {
    switch (event.type) {
      case 'open':
        isOpen = true;
        for (const msg of sendQueue.splice(0)) {
          void native.send(msg);
        }
        onOpenCb?.();
        break;
      case 'message':
        onMessageCb?.(event.data);
        break;
      case 'error':
        // onFailure in Kotlin — treat as close so the caller knows the socket is dead.
        isOpen = false;
        sub.remove();
        onCloseCb?.();
        break;
      case 'close':
        // A remote close means this socket is dead; App.tsx's onClose handler spins up a fresh
        // socket (with its own listener on the same global native channel). Remove THIS listener
        // here too — the 'error' case and close() already do — or every past reconnect's stale
        // listener keeps dispatching each incoming frame, re-processing every relay event N+1×.
        isOpen = false;
        sub.remove();
        onCloseCb?.();
        break;
    }
  });

  // Start connection — RelayClient's onOpen callback fires when the socket opens.
  // On failure (SOCKS unreachable, circuit down), fire onClose so RelayClient and
  // callers know the socket is dead rather than silently waiting for the publish timer.
  void native.connect(onionUrl, socks.host, socks.port).catch(() => {
    sub.remove();
    onCloseCb?.();
  });

  return {
    send(data: string): void {
      if (isOpen) {
        void native.send(data);
      } else {
        sendQueue.push(data);
      }
    },
    onMessage(cb: (data: string) => void): void {
      onMessageCb = cb;
    },
    onOpen(cb: () => void): void {
      onOpenCb = cb;
    },
    onClose(cb: () => void): void {
      onCloseCb = cb;
    },
    close(): void {
      sub.remove();
      void native.close();
    },
  };
}
