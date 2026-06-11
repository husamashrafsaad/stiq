import {AutoLock} from './autolock';

describe('AutoLock', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('starts locked and unlocks', () => {
    const lock = new AutoLock(60_000);
    expect(lock.getState()).toBe('locked');
    lock.unlock();
    expect(lock.getState()).toBe('unlocked');
  });

  it('locks after the inactivity timeout', () => {
    const lock = new AutoLock(60_000);
    const states: string[] = [];
    lock.onChange(s => states.push(s));

    lock.unlock();
    jest.advanceTimersByTime(59_000);
    expect(lock.getState()).toBe('unlocked');
    jest.advanceTimersByTime(2_000);
    expect(lock.getState()).toBe('locked');
    expect(states).toEqual(['unlocked', 'locked']);
  });

  it('touch() refreshes the inactivity timer', () => {
    const lock = new AutoLock(60_000);
    lock.unlock();
    jest.advanceTimersByTime(50_000);
    lock.touch(); // activity
    jest.advanceTimersByTime(50_000); // 100s total, but only 50s since touch
    expect(lock.getState()).toBe('unlocked');
    jest.advanceTimersByTime(11_000);
    expect(lock.getState()).toBe('locked');
  });

  it('touch() does nothing while locked', () => {
    const lock = new AutoLock(60_000);
    lock.touch();
    expect(lock.getState()).toBe('locked');
  });

  it('lock() is immediate and idempotent for state', () => {
    const lock = new AutoLock(60_000);
    lock.unlock();
    lock.lock();
    expect(lock.getState()).toBe('locked');
    lock.dispose();
  });
});
