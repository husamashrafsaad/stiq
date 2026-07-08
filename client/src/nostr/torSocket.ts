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
import {log} from '../util/log';
import type {RelaySocket} from './socket';

interface StiqSocketNativeModule {
  connect(
    socketId: string,
    url: string,
    socksHost: string,
    socksPort: number,
    socksUser: string,
    socksPass: string,
  ): Promise<void>;
  send(socketId: string, message: string): Promise<void>;
  close(socketId: string): Promise<void>;
}

type SocketEvent =
  | {socketId: string; type: 'open'}
  | {socketId: string; type: 'message'; data: string}
  | {socketId: string; type: 'error'; data: string}
  | {socketId: string; type: 'close'};

let nextSocketId = 0;

/**
 * Anonymity finding #1 — isolate BLIND-POST publishes onto their own Tor circuit.
 *
 * The long-lived feed socket carries identity-scoped REQs (DM `#p:[myNpub]`, self-lists, group
 * subs). Publishing a blind post's EVENT on that SAME socket means the relay sees the blind write
 * and the real-npub REQs arrive on one circuit — a correlation handle on authorship. When this flag
 * is ON, `createTorRelaySocket` returns a socket that can spawn a FRESH ephemeral sibling socket
 * (its own socketId ⇒ its own SOCKS-auth credential ⇒ its own Tor circuit — IsolateSOCKSAuth) for a
 * single blind-post publish, so the blind EVENT never rides the identity circuit.
 *
 * ENABLED (audit #1 full deanonymization closure): blind-post publishes ride a dedicated Tor circuit
 * distinct from the identity-scoped REQ circuit. A fresh rendezvous per blind post is slower and more
 * failure-prone than reusing the warm feed circuit, so this is under on-device Tor validation — if it
 * proves unreliable on a real device, revert this const to `false` (byte-identical to the previous
 * single-circuit publish) and add the periodic-retry follow-up. Per-call `{isolatePublishCircuit}`
 * still overrides for tests.
 */
export const ISOLATE_BLIND_PUBLISH_CIRCUIT = true;

/**
 * A relay socket that can, on demand, open a dedicated circuit-isolated sibling socket for a single
 * blind-post publish. Only present on the returned socket when publish-circuit isolation is enabled;
 * RelayClient duck-types for `openPublishCircuit` and falls back to the shared socket when absent.
 */
export interface IsolatingRelaySocket extends RelaySocket {
  /**
   * Open a fresh Tor-routed sibling socket to the SAME relay onion, with its own socketId (⇒ its own
   * SOCKS credential ⇒ its own Tor circuit). Returns null when a dedicated circuit can't be built
   * right now (Tor momentarily offline, or the native module is absent) — the caller then queues the
   * blind post for retry rather than leaking it onto the identity circuit.
   */
  openPublishCircuit(): RelaySocket | null;
}

function getNativeSocketModule(): StiqSocketNativeModule | undefined {
  return (NativeModules as {StiqSocket?: StiqSocketNativeModule}).StiqSocket;
}

/**
 * Build a relay socket routed through Tor. Throws if Tor is not connected or if
 * the StiqSocket native module is not linked. Each call mints a unique socketId, so passing it as
 * the SOCKS username/password engages Tor's IsolateSOCKSAuth — every socket gets its own circuit.
 */
function openTorSocket(manager: TorManager, onionUrl: string): RelaySocket {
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
    // Privacy-safe transport trace: event type + local socket sequence only, never payload data.
    // Through the app's leveled logger (dev-console + bounded ring), so it doesn't spam release logs.
    log.info('torsocket', socketId, event.type);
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
  //
  // Per-session SOCKS auth (audit #49): the socketId is unique per socket instance, so passing it as
  // the SOCKS username/password engages Tor's IsolateSOCKSAuth and gives each logical relay session
  // (the long-lived feed/publish socket, the enrollment socket, the token-draw socket) its own
  // circuit — they are never multiplexed onto one shared circuit.
  void native
    .connect(socketId, onionUrl, socks.host, socks.port, socketId, socketId)
    .catch(() => {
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

/**
 * Build the app's relay socket over Tor. The returned socket carries the feed subscription and — by
 * default — publishes too, exactly as before.
 *
 * When publish-circuit isolation is enabled (see {@link ISOLATE_BLIND_PUBLISH_CIRCUIT}, or the
 * per-call `opts.isolatePublishCircuit` override used by tests / a future on-device toggle), the
 * returned socket additionally exposes `openPublishCircuit()`, which RelayClient uses to send a
 * blind post's EVENT over a FRESH sibling socket — its own socketId ⇒ its own Tor circuit — so the
 * blind write never shares a circuit with this socket's identity-scoped REQs (anonymity finding #1).
 * A sibling is a full, independent Tor-routed socket built by the same code path, so it inherits all
 * of the base socket's buffering/close semantics; the caller owns its lifecycle (opens it, sends one
 * EVENT, waits for the OK, closes it).
 *
 * With isolation disabled (the default) the extra method is ABSENT, so behaviour is byte-identical to
 * the previous single-circuit publish and no caller can accidentally engage it.
 */
export function createTorRelaySocket(
  manager: TorManager,
  onionUrl: string,
  opts: {isolatePublishCircuit?: boolean} = {},
): RelaySocket {
  const base = openTorSocket(manager, onionUrl);
  const isolate = opts.isolatePublishCircuit ?? ISOLATE_BLIND_PUBLISH_CIRCUIT;
  if (!isolate) {
    return base;
  }
  const isolating: IsolatingRelaySocket = {
    ...base,
    openPublishCircuit(): RelaySocket | null {
      // Re-derive the transport fresh each time: Tor may have reconnected (new SOCKS port) or dropped
      // since this socket opened. Any failure (offline / native missing) yields null so the caller
      // queues the blind post for retry rather than falling back onto the identity circuit.
      try {
        return openTorSocket(manager, onionUrl);
      } catch {
        return null;
      }
    },
  };
  return isolating;
}
