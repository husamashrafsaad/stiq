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
  connect(socketId: string, url: string, socksHost: string, socksPort: number): Promise<void>;
  send(socketId: string, message: string): Promise<void>;
  close(socketId: string): Promise<void>;
}

type SocketEvent =
  | {socketId: string; type: 'open'}
  | {socketId: string; type: 'message'; data: string}
  | {socketId: string; type: 'error'; data: string}
  | {socketId: string; type: 'close'};

let nextSocketId = 0;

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

  const socketId = `stiq-socket-${++nextSocketId}`;
  const emitter = new NativeEventEmitter(native as unknown as NativeModule);
  let onMessageCb: ((data: string) => void) | undefined;
  let onOpenCb: (() => void) | undefined;
  let onCloseCb: (() => void) | undefined;

  // Buffer messages sent before the WebSocket handshake completes.
  let isOpen = false;
  let terminalClosed = false;
  let replayClose = false;
  const sendQueue: string[] = [];

  let sub: {remove: () => void};
  const notifyRemoteClose = (): void => {
    if (terminalClosed) return;
    terminalClosed = true;
    replayClose = true;
    isOpen = false;
    sub.remove();
    onCloseCb?.();
  };

  sub = emitter.addListener('StiqSocket', (event: SocketEvent) => {
    if (event.socketId !== socketId) return;
    switch (event.type) {
      case 'open':
        isOpen = true;
        for (const msg of sendQueue.splice(0)) {
          void native.send(socketId, msg);
        }
        onOpenCb?.();
        break;
      case 'message':
        onMessageCb?.(event.data);
        break;
      case 'error':
        // onFailure in Kotlin — treat as close so the caller knows the socket is dead.
        notifyRemoteClose();
        break;
      case 'close':
        // A remote close means this socket is dead; App.tsx's onClose handler spins up a fresh
        // socket (with its own listener on the same global native channel). Remove THIS listener
        // here too — the 'error' case and close() already do — or every past reconnect's stale
        // listener keeps dispatching each incoming frame, re-processing every relay event N+1×.
        notifyRemoteClose();
        break;
    }
  });

  // Start connection — RelayClient's onOpen callback fires when the socket opens.
  // On failure (SOCKS unreachable, circuit down), fire onClose so RelayClient and
  // callers know the socket is dead rather than silently waiting for the publish timer.
  void native.connect(socketId, onionUrl, socks.host, socks.port).catch(() => {
    notifyRemoteClose();
  });

  return {
    send(data: string): void {
      if (terminalClosed) return;
      if (isOpen) {
        void native.send(socketId, data);
      } else {
        sendQueue.push(data);
      }
    },
    onMessage(cb: (data: string) => void): void {
      onMessageCb = cb;
    },
    onOpen(cb: () => void): void {
      onOpenCb = cb;
      // The native connection starts before this wrapper is returned. Enrollment performs key
      // generation + PoW before registering onOpen, so a fast onion handshake can win that race.
      // Replay the state to late subscribers; otherwise their first frames stay unsent until the
      // exchange's 90-second timeout.
      if (isOpen) {
        cb();
      }
    },
    onClose(cb: () => void): void {
      onCloseCb = cb;
      // The onion connect can fail while enrollment is still doing crypto/PoW, before it has had
      // a chance to register this callback. Replay that terminal state just like late onOpen.
      if (replayClose) {
        cb();
      }
    },
    close(): void {
      terminalClosed = true; // intentional local close must not look like a connection failure
      sub.remove();
      void native.close(socketId);
    },
  };
}
