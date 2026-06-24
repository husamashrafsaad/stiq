/**
 * Top-level screen routing (PLAN.md §3.3, §3.5). Pure decision so it is unit-testable.
 *
 * Order: onboarding gates everything (you can't lock what isn't set up); once enrolled the
 * lock gates the app; otherwise the main feed. The feed itself reads from cache, so it
 * shows regardless of Tor connection (the connection is a banner, not a gate).
 */
import type {LockState} from '../lock/autolock';

export type Screen = 'onboarding' | 'lock' | 'feed';

export function resolveScreen(input: {enrolled: boolean; lock: LockState; pinEnabled?: boolean}): Screen {
  if (!input.enrolled) {
    return 'onboarding';
  }
  if (input.lock === 'locked' && input.pinEnabled !== false) {
    return 'lock';
  }
  return 'feed';
}
