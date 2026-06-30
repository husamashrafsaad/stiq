import {relTimeShort, relTimeAgo} from './relTime';

const NOW = 1_700_000_000_000; // fixed wall clock (ms)
const nowS = Math.floor(NOW / 1000);

describe('relTimeShort', () => {
  it('buckets seconds → "now"', () => {
    expect(relTimeShort(nowS - 30, NOW)).toBe('now');
    expect(relTimeShort(nowS, NOW)).toBe('now');
  });
  it('buckets minutes/hours/days', () => {
    expect(relTimeShort(nowS - 120, NOW)).toBe('2m');
    expect(relTimeShort(nowS - 7200, NOW)).toBe('2h');
    expect(relTimeShort(nowS - 172800, NOW)).toBe('2d');
  });
  it('buckets >30d → months', () => {
    expect(relTimeShort(nowS - 5_184_000, NOW)).toBe('2mo');
  });
});

describe('relTimeAgo', () => {
  it('adds the "ago" suffix and "just now" floor', () => {
    expect(relTimeAgo(nowS - 30, NOW)).toBe('just now');
    expect(relTimeAgo(nowS - 120, NOW)).toBe('2m ago');
    expect(relTimeAgo(nowS - 7200, NOW)).toBe('2h ago');
    expect(relTimeAgo(nowS - 172800, NOW)).toBe('2d ago');
  });
});
