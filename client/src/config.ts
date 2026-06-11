/**
 * Static, compile-time configuration.
 *
 * NOTE: the relay `.onion` URL and issuer key arrive via the onboarding community QR
 * (PLAN.md §3.3) and are stored at runtime — intentionally NOT hardcoded here.
 * Hardcoded moderator npubs live in `moderation/moderators.ts` (PLAN.md §3.4).
 */

export const APP_NAME = 'stiq';

/** Auto-lock threshold in milliseconds (PLAN.md §3.5). */
export const AUTO_LOCK_MS = 60_000;

/**
 * Hard invariant: the client never opens a clearnet connection to the relay.
 * All transport goes through the bundled Tor daemon (PLAN.md §3.2, Step 4).
 */
export const ALLOW_CLEARNET_FALLBACK = false as const;
