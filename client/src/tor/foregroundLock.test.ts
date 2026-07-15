/**
 * Regression coverage for the cross-driver Tor guard (see foregroundLock.ts for the full contract).
 *
 * The bug this guards against: `foregroundOwnsTorNow()` used to be a plain flag flipped only at
 * App.tsx's mount/unmount, so it stayed `true` for the whole lifetime of an alive-but-backgrounded
 * process — exactly when the headless background sync is supposed to run. The fix tracks live
 * `AppState` inside this module, so we mock `react-native`'s `AppState` here to drive it directly
 * (the RN jest preset's own AppState mock is a static no-op, so real transitions must be simulated).
 */
let appStateChangeCb: ((state: string) => void) | undefined;

jest.mock('react-native', () => ({
  AppState: {
    currentState: 'active',
    addEventListener: jest.fn((_event: string, cb: (state: string) => void) => {
      appStateChangeCb = cb;
      return {remove: jest.fn()};
    }),
  },
}));

import {
  foregroundOwnsTorNow,
  setForegroundOwnsTor,
  backgroundSyncOwnsTorNow,
  setBackgroundSyncOwnsTor,
  requestBackgroundSyncAbort,
  shouldBackgroundSyncAbort,
  clearBackgroundSyncAbort,
  waitForBackgroundSyncRelease,
  setDormantDaemon,
  adoptableDormantDaemon,
} from './foregroundLock';
import type {TorManager} from './TorManager';

describe('foregroundLock', () => {
  beforeEach(() => {
    // Simulate App.tsx's mount-once effect: the Tor-owning effect is alive for the whole test.
    setForegroundOwnsTor(true);
    appStateChangeCb?.('active');
  });

  it('is true while genuinely foregrounded (AppState active) and the effect is mounted', () => {
    expect(foregroundOwnsTorNow()).toBe(true);
  });

  it('flips false the instant the app backgrounds — even though the effect stays mounted', () => {
    // This is the exact bug scenario: App.tsx never calls setForegroundOwnsTor(false) here (its
    // effect has an empty dep array and stays mounted), yet the guard must still release Tor so
    // the headless WorkManager task can proceed.
    appStateChangeCb?.('background');
    expect(foregroundOwnsTorNow()).toBe(false);
  });

  it('is also false for the transient "inactive" state', () => {
    appStateChangeCb?.('inactive');
    expect(foregroundOwnsTorNow()).toBe(false);
  });

  it('returns to true once the app is foregrounded again', () => {
    appStateChangeCb?.('background');
    expect(foregroundOwnsTorNow()).toBe(false);
    appStateChangeCb?.('active');
    expect(foregroundOwnsTorNow()).toBe(true);
  });

  it('stays false while active if the Tor-owning effect was never mounted', () => {
    setForegroundOwnsTor(false);
    appStateChangeCb?.('active');
    expect(foregroundOwnsTorNow()).toBe(false);
  });
});

describe('background sync ownership (background → foreground direction)', () => {
  afterEach(() => {
    // Leave the module in its default "nobody owns anything" state for later tests/files.
    setBackgroundSyncOwnsTor(false);
    clearBackgroundSyncAbort();
  });

  it('reports ownership only while the background sync has marked itself as owning Tor', () => {
    expect(backgroundSyncOwnsTorNow()).toBe(false);
    setBackgroundSyncOwnsTor(true);
    expect(backgroundSyncOwnsTorNow()).toBe(true);
    setBackgroundSyncOwnsTor(false);
    expect(backgroundSyncOwnsTorNow()).toBe(false);
  });

  it('lets the foreground request an abort that the background sync can observe and clear', () => {
    expect(shouldBackgroundSyncAbort()).toBe(false);
    requestBackgroundSyncAbort();
    expect(shouldBackgroundSyncAbort()).toBe(true);
    // A fresh background-sync run clears any stale request before proceeding.
    clearBackgroundSyncAbort();
    expect(shouldBackgroundSyncAbort()).toBe(false);
  });

  it('waitForBackgroundSyncRelease resolves immediately when nothing owns Tor', async () => {
    expect(backgroundSyncOwnsTorNow()).toBe(false);
    // Should not hang — resolves without needing a release signal or the timeout to fire.
    await expect(waitForBackgroundSyncRelease(50)).resolves.toBeUndefined();
  });

  it('waitForBackgroundSyncRelease resolves as soon as the background sync releases ownership', async () => {
    setBackgroundSyncOwnsTor(true);
    let resolved = false;
    const pending = waitForBackgroundSyncRelease(5_000).then(() => {
      resolved = true;
    });
    // Give the pending promise a tick to prove it does NOT resolve on its own while still owned.
    await Promise.resolve();
    expect(resolved).toBe(false);

    setBackgroundSyncOwnsTor(false);
    await pending;
    expect(resolved).toBe(true);
  });

  it('waitForBackgroundSyncRelease falls back to the timeout if ownership is never released', async () => {
    jest.useFakeTimers();
    try {
      setBackgroundSyncOwnsTor(true);
      let resolved = false;
      const pending = waitForBackgroundSyncRelease(1_000).then(() => {
        resolved = true;
      });
      jest.advanceTimersByTime(999);
      await Promise.resolve();
      expect(resolved).toBe(false);

      jest.advanceTimersByTime(1);
      await pending;
      expect(resolved).toBe(true);
      // Ownership itself is untouched by the timeout firing — only the wait gives up.
      expect(backgroundSyncOwnsTorNow()).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('dormant-daemon adoption (T4, foreground → background-sync)', () => {
  // A stand-in for the live-but-dormant TorManager the foreground publishes. Only its identity
  // matters here — adoptableDormantDaemon() hands back exactly what setDormantDaemon() stored.
  const fakeDaemon = {} as TorManager;

  afterEach(() => {
    setDormantDaemon(null); // leave the module at its "nothing to adopt" default for later files
  });

  it('has nothing to adopt by default (cold headless context / dormancy off)', () => {
    expect(adoptableDormantDaemon()).toBeNull();
  });

  it('hands a background sync the exact daemon the foreground published for adoption', () => {
    setDormantDaemon(fakeDaemon);
    expect(adoptableDormantDaemon()).toBe(fakeDaemon);
  });

  it('clears the adoptable handle when the foreground reclaims Tor (exit) or force-kills it', () => {
    setDormantDaemon(fakeDaemon);
    expect(adoptableDormantDaemon()).toBe(fakeDaemon);
    setDormantDaemon(null);
    expect(adoptableDormantDaemon()).toBeNull();
  });
});
