/**
 * Static, compile-time configuration.
 *
 * NOTE: the relay `.onion` URL is provided per-user via the QR onboarding flow
 * (PLAN.md Step 6) and stored at runtime — it is intentionally NOT hardcoded here.
 * Moderator npubs ARE hardcoded (PLAN.md §3.4) and will be added in Step 8.
 */

export const APP_NAME = 'stiq';

/** Auto-lock threshold in milliseconds (PLAN.md §3.5). */
export const AUTO_LOCK_MS = 60_000;

/**
 * Hard invariant: the client never opens a clearnet connection to the relay.
 * All transport goes through the bundled Tor daemon (PLAN.md §3.2, Step 4).
 */
export const ALLOW_CLEARNET_FALLBACK = false as const;

/** Hardcoded moderator npubs — populated in Step 8. */
export const MODERATOR_NPUBS: readonly string[] = [];
