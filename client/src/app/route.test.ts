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
});
