/**
 * Relay reconnect backoff — a pure schedule extracted so App.tsx's reconnect loop stays a thin
 * wrapper and the timing policy is unit-testable in isolation.
 *
 * A dead onion circuit over a throttled network fails within seconds. The old fixed 3s retry both
 * hammered the relay and churned half-built Tor circuits during an outage. Capped exponential
 * backoff keyed on the consecutive-failure streak lets a persistent outage settle into an
 * infrequent poll while keeping a fast first retry after any success (the streak resets to 0).
 */
export const RELAY_BACKOFF_BASE_MS = 5_000;
export const RELAY_BACKOFF_MAX_MS = 60_000;

/**
 * Delay before the next reconnect attempt given the current consecutive-failure `streak` (1 = the
 * first failure). Doubles from BASE up to MAX: 5s, 10s, 20s, 40s, 60s (capped), 60s, …
 * A streak of 0 (or less) — i.e. right after a success — yields the base delay.
 *
 * To avoid thundering-herd reconnections (all clients reconnecting simultaneously after a relay
 * outage), the delay includes +/-20% jitter: final = MIN(MAX, base * (0.8 + 0.4 * rng())).
 * The optional `rng` parameter is a function returning [0, 1) for testability; it defaults to
 * Math.random() for production.
 */
export function relayBackoffMs(streak: number, rng: () => number = Math.random): number {
  const base = Math.min(RELAY_BACKOFF_MAX_MS, RELAY_BACKOFF_BASE_MS * 2 ** Math.max(0, streak - 1));
  return Math.min(RELAY_BACKOFF_MAX_MS, base * (0.8 + 0.4 * rng()));
}

/**
 * Tor rate-limits NEWNYM to roughly once per 10s, so requesting a fresh circuit on every fast
 * failure wastes the rotation (Tor ignores it) and churns half-built circuits. Rotate only every
 * Nth failure. With N=2 and a streak incremented before the check, `streak % N === 1` fires on the
 * 1st, 3rd, 5th, … failure — an immediate first rotation, then one every other attempt.
 */
export const RELAY_NEWNYM_EVERY = 2;

/** Whether to request a fresh Tor circuit for this failure `streak` (see RELAY_NEWNYM_EVERY). */
export function shouldRotateCircuit(streak: number): boolean {
  return streak % RELAY_NEWNYM_EVERY === 1;
}
