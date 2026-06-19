/**
 * Static, compile-time configuration.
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

/**
 * Baked-in community config (single-community build).
 * RELAY_ONION_WS: the relay's hidden service websocket URL.
 * ISSUER_PUBLIC_KEY_B64: base64 DER of the issuer RSA public key (SPKI).
 */
export const RELAY_ONION_WS =
  'ws://3dfoj2ubybxzgbaphzqmd3nvpfrqdonn3pdtqd4amnmu4jegbunos7qd.onion';

export const ISSUER_PUBLIC_KEY_B64 =
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAxQPkMbp0rjKWzxFGe1nT' +
  'mZrkCZsTN1VAgqMumHnlT/nkOAFP/uMwmeMbqTUOrL1xjO4LbcbbWdF/w9adgUja' +
  'kH7b+bcU56E0BZASuV9eDBY3L4BzCn5sQJhRl/cXJJKWdh8vSY7a9RP5IuoqXWtb' +
  'BZfHtY2tHlJep+GXVLw6D7EIwZh8u7iGP1poZm1uwbg8N+Dx+2SZoV3WNsMgGPAh' +
  'Dj+HmAxpT07CuknUk6SIdqturyRODYUWlO6ccr89KTtLEfeANiKCjDqffo1U7mwl' +
  'ZCLyk2Jn/gtXNGycXZeejNl67OpXursgYSTDCIPmHowIaJVSaAbHbVsAqJm+ukSu' +
  'ewIDAQAB';
