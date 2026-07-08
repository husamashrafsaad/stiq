import {PinAttemptLimiter, FREE_ATTEMPTS} from './attemptLimiter';
import {InMemorySecureStorage} from '../keys/keystore';

describe('PinAttemptLimiter (finding #21)', () => {
  it('allows the free attempts, then imposes an escalating lockout', async () => {
    let now = 1_000_000;
    const limiter = new PinAttemptLimiter(new InMemorySecureStorage(), () => now);

    // The free allowance imposes no lockout.
    for (let i = 0; i < FREE_ATTEMPTS; i++) {
      await limiter.recordFailure();
      expect(await limiter.isLockedOut()).toBe(false);
    }

    // The next failure arms the first lockout window.
    await limiter.recordFailure();
    expect(await limiter.isLockedOut()).toBe(true);
    const first = await limiter.lockoutRemainingMs();
    expect(first).toBeGreaterThan(0);

    // Once the window elapses, the lockout lifts.
    now += first;
    expect(await limiter.isLockedOut()).toBe(false);

    // A further failure escalates to a strictly LONGER window than the first.
    await limiter.recordFailure();
    expect(await limiter.lockoutRemainingMs()).toBeGreaterThan(first);
  });

  it('clears the counter and any lockout on success', async () => {
    let now = 5_000;
    const limiter = new PinAttemptLimiter(new InMemorySecureStorage(), () => now);
    for (let i = 0; i <= FREE_ATTEMPTS; i++) await limiter.recordFailure();
    expect(await limiter.isLockedOut()).toBe(true);

    await limiter.recordSuccess();
    expect(await limiter.isLockedOut()).toBe(false);
    expect(await limiter.lockoutRemainingMs()).toBe(0);
  });

  it('persists the counter across instances (an app restart cannot reset it)', async () => {
    const now = 10;
    const storage = new InMemorySecureStorage();
    // Each failure is recorded by a FRESH limiter, simulating the app being killed between guesses.
    for (let i = 0; i <= FREE_ATTEMPTS; i++) {
      await new PinAttemptLimiter(storage, () => now).recordFailure();
    }
    expect(await new PinAttemptLimiter(storage, () => now).isLockedOut()).toBe(true);
  });

  it('reset() forgets the counter entirely', async () => {
    const now = 42;
    const storage = new InMemorySecureStorage();
    const limiter = new PinAttemptLimiter(storage, () => now);
    for (let i = 0; i <= FREE_ATTEMPTS; i++) await limiter.recordFailure();
    expect(await limiter.isLockedOut()).toBe(true);

    await limiter.reset();
    expect(await limiter.isLockedOut()).toBe(false);
    // A brand-new instance also sees a clean slate (the persisted blob is gone).
    expect(await new PinAttemptLimiter(storage, () => now).isLockedOut()).toBe(false);
  });
});
