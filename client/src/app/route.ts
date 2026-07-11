/**
 * Top-level screen routing (PLAN.md §3.3, §3.5; NEWSSTAND_ARCHITECTURE.md §6). Pure decision so it
 * is unit-testable.
 *
 * Order: onboarding gates everything (you can't lock what isn't set up) — EXCEPT a reader-only user,
 * who browses the newsstand with no community and no keys (the deniability surface). Once enrolled
 * the lock gates the app; then Newsstand Mode boots into the newsstand instead of the feed;
 * otherwise the main feed. The feed itself reads from cache, so it shows regardless of Tor
 * connection (the connection is a banner, not a gate).
 */
import type {LockState} from '../lock/autolock';

export type Screen = 'onboarding' | 'lock' | 'feed' | 'newsstand';

export function resolveScreen(input: {
  enrolled: boolean;
  lock: LockState;
  pinEnabled?: boolean;
  /** Persisted flag: the user chose "just browse" — no community, no keys minted. */
  readerOnly?: boolean;
  /** Newsstand Mode: boot straight into the newsstand (enrolled users). Boot-surface only. */
  nsMode?: boolean;
}): Screen {
  if (!input.enrolled) {
    return input.readerOnly ? 'newsstand' : 'onboarding';
  }
  if (input.lock === 'locked' && input.pinEnabled !== false) {
    return 'lock';
  }
  return input.nsMode ? 'newsstand' : 'feed';
}
