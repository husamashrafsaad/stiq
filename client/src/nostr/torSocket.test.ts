/**
 * torSocket listener-lifecycle tests. The native StiqSocket module emits 'StiqSocket' events on a
 * global NativeEventEmitter channel; each createTorRelaySocket() adds one listener. If a listener
 * is not removed when its socket dies, App.tsx's reconnect spins up a fresh socket + listener on
 * the SAME channel, and every stale listener re-dispatches each incoming frame — so after N
 * reconnects a single relay frame is processed N+1×. These tests assert the listener is removed on
 * EVERY death path (remote 'close', 'error'/onFailure, and local close()).
 */
import type {TorManager} from '../tor';

// ── Mock react-native so NativeEventEmitter is a controllable in-memory dispatcher. ──
// State lives on globalThis (jest.mock factories are hoisted above imports and may only reference
// `mock`-prefixed outer variables; a global sidesteps that restriction cleanly).
type Handler = (event: unknown) => void;
interface MockState {
  listeners: Set<Handler>;
  removeCalls: number;
}
const mockGlobal = globalThis as unknown as {__stiqSocketMock: MockState};
mockGlobal.__stiqSocketMock = {listeners: new Set(), removeCalls: 0};

jest.mock('react-native', () => {
  // Read the shared state lazily (per call) — the factory is hoisted and may run before the
  // top-level assignment below, so capturing it once here would grab `undefined`.
  const getState = (): MockState =>
    (globalThis as unknown as {__stiqSocketMock: MockState}).__stiqSocketMock;
  return {
    NativeModules: {
      StiqSocket: {
        connect: jest.fn().mockResolvedValue(undefined),
        send: jest.fn().mockResolvedValue(undefined),
        close: jest.fn().mockResolvedValue(undefined),
      },
    },
    NativeEventEmitter: class {
      addListener(_event: string, handler: (e: unknown) => void): {remove: () => void} {
        const state = getState();
        state.listeners.add(handler);
        return {
          remove: () => {
            state.removeCalls++;
            state.listeners.delete(handler);
          },
        };
      }
    },
  };
});

import {createTorRelaySocket} from './torSocket';

const state = mockGlobal.__stiqSocketMock;

/** Fire a native 'StiqSocket' event to every registered listener (what the emitter would do). */
function emitNative(event: unknown): void {
  for (const h of [...state.listeners]) h(event);
}

const fakeManager = {
  getSocksProxy: () => ({host: '127.0.0.1', port: 9050}),
} as unknown as TorManager;

// A valid Tor v3 onion host: exactly 56 base32 (a-z, 2-7) chars + .onion.
const ONION = `ws://${'a'.repeat(56)}.onion`;

beforeEach(() => {
  state.listeners.clear();
  state.removeCalls = 0;
});

describe('createTorRelaySocket listener lifecycle', () => {
  it('removes the native listener on a remote close (the routine flaky-Tor drop)', () => {
    const socket = createTorRelaySocket(fakeManager, ONION);
    let closed = false;
    socket.onClose(() => (closed = true));
    expect(state.listeners.size).toBe(1);

    emitNative({type: 'close'});

    expect(closed).toBe(true);
    expect(state.removeCalls).toBe(1);
    expect(state.listeners.size).toBe(0); // no leaked listener
  });

  it('a frame delivered AFTER a remote close is processed exactly once, not once per past socket', () => {
    const received: string[] = [];

    // First socket connects, receives one frame, then the remote side drops it.
    const s1 = createTorRelaySocket(fakeManager, ONION);
    s1.onMessage(d => received.push(`s1:${d}`));
    emitNative({type: 'open'});
    emitNative({type: 'message', data: 'frame-a'});
    emitNative({type: 'close'}); // remote close — its listener MUST be removed here

    // Reconnect: a fresh socket on the same global channel.
    const s2 = createTorRelaySocket(fakeManager, ONION);
    s2.onMessage(d => received.push(`s2:${d}`));
    emitNative({type: 'open'});
    emitNative({type: 'message', data: 'frame-b'});

    // frame-b must reach ONLY the live socket. If s1's listener leaked, it would re-dispatch
    // frame-b too (the N+1 processing bug).
    expect(received).toEqual(['s1:frame-a', 's2:frame-b']);
    expect(state.listeners.size).toBe(1); // only the live socket's listener remains
  });

  it('removes the native listener on an error/onFailure event', () => {
    const socket = createTorRelaySocket(fakeManager, ONION);
    let closed = false;
    socket.onClose(() => (closed = true));

    emitNative({type: 'error', data: 'boom'});

    expect(closed).toBe(true);
    expect(state.listeners.size).toBe(0);
  });

  it('removes the native listener on a local close()', () => {
    const socket = createTorRelaySocket(fakeManager, ONION);
    socket.close();
    expect(state.listeners.size).toBe(0);
  });
});
