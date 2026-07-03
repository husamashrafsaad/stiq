import {
  relayBackoffMs,
  shouldRotateCircuit,
  RELAY_BACKOFF_BASE_MS,
  RELAY_BACKOFF_MAX_MS,
} from './reconnectBackoff';

describe('relayBackoffMs', () => {
  it('doubles from the base delay and caps at the max', () => {
    // streak: 1→5s, 2→10s, 3→20s, 4→40s, 5→60s(cap), 6+→60s.
    expect(relayBackoffMs(1)).toBe(5_000);
    expect(relayBackoffMs(2)).toBe(10_000);
    expect(relayBackoffMs(3)).toBe(20_000);
    expect(relayBackoffMs(4)).toBe(40_000);
    expect(relayBackoffMs(5)).toBe(RELAY_BACKOFF_MAX_MS);
    expect(relayBackoffMs(6)).toBe(RELAY_BACKOFF_MAX_MS);
    expect(relayBackoffMs(20)).toBe(RELAY_BACKOFF_MAX_MS);
  });

  it('yields the base delay for a reset (0 / negative) streak — fast first retry after success', () => {
    expect(relayBackoffMs(0)).toBe(RELAY_BACKOFF_BASE_MS);
    expect(relayBackoffMs(-3)).toBe(RELAY_BACKOFF_BASE_MS);
  });

  it('never exceeds the cap and is monotonically non-decreasing', () => {
    let prev = 0;
    for (let streak = 1; streak <= 12; streak++) {
      const d = relayBackoffMs(streak);
      expect(d).toBeGreaterThanOrEqual(prev);
      expect(d).toBeLessThanOrEqual(RELAY_BACKOFF_MAX_MS);
      prev = d;
    }
  });
});

describe('shouldRotateCircuit (NEWNYM every Nth failure)', () => {
  it('rotates on the 1st failure then every other one, not on every failure', () => {
    // streak is incremented before the check, so: 1 yes, 2 no, 3 yes, 4 no, …
    expect([1, 2, 3, 4, 5, 6].map(shouldRotateCircuit)).toEqual([
      true,
      false,
      true,
      false,
      true,
      false,
    ]);
  });
});
