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

import {foregroundOwnsTorNow, setForegroundOwnsTor} from './foregroundLock';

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
