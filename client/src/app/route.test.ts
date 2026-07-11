import {resolveScreen} from './route';

describe('resolveScreen', () => {
  it('shows onboarding until enrolled (even if locked)', () => {
    expect(resolveScreen({enrolled: false, lock: 'unlocked'})).toBe('onboarding');
    expect(resolveScreen({enrolled: false, lock: 'locked'})).toBe('onboarding');
  });

  it('locks an enrolled app until unlocked', () => {
    expect(resolveScreen({enrolled: true, lock: 'locked'})).toBe('lock');
  });

  it('shows the feed when enrolled and unlocked', () => {
    expect(resolveScreen({enrolled: true, lock: 'unlocked'})).toBe('feed');
  });

  it('a reader-only (un-enrolled) user browses the newsstand instead of onboarding', () => {
    expect(resolveScreen({enrolled: false, lock: 'unlocked', readerOnly: true})).toBe('newsstand');
    // reader-only never bypasses onboarding for a normal (non-reader) un-enrolled user
    expect(resolveScreen({enrolled: false, lock: 'unlocked', readerOnly: false})).toBe('onboarding');
  });

  it('Newsstand Mode boots an enrolled+unlocked user into the newsstand', () => {
    expect(resolveScreen({enrolled: true, lock: 'unlocked', nsMode: true})).toBe('newsstand');
    // but the lock still gates it (boot-surface only, not a bypass)
    expect(resolveScreen({enrolled: true, lock: 'locked', nsMode: true})).toBe('lock');
  });
});
