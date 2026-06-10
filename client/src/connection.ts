/**
 * Connection state model for the Tor transport.
 *
 * The real Tor daemon, obfs4 bridges, and WebSocket wiring land in PLAN.md Steps 4–5.
 * This module only defines the state machine the UI renders against, so the offline-first
 * posture (no clearnet fallback) is encoded from the very first build.
 */

export type ConnectionState =
  | 'disconnected'
  | 'starting-tor'
  | 'connecting-bridge'
  | 'connected'
  | 'offline';

/** Human-readable label for each state. Used by the offline-gated shell. */
export function describeConnection(state: ConnectionState): string {
  switch (state) {
    case 'disconnected':
      return 'Disconnected';
    case 'starting-tor':
      return 'Starting Tor…';
    case 'connecting-bridge':
      return 'Connecting through bridge…';
    case 'connected':
      return 'Connected via Tor';
    case 'offline':
      return 'Offline — Tor unavailable';
  }
}

/** Whether the main feed may render. Only a live Tor circuit unlocks the UI. */
export function isOnline(state: ConnectionState): boolean {
  return state === 'connected';
}
