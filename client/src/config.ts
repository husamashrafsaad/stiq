/**
 * Static, compile-time configuration.
 * Hardcoded moderator npubs live in `moderation/moderators.ts` (PLAN.md §3.4).
 */

export const APP_NAME = 'stiq';

/**
 * NIP-13 proof-of-work difficulty (leading zero bits) the relay requires on DM gift wraps
 * (kind 1059). MUST match the relay's `pow_difficulty` config — the relay rejects any gift
 * wrap below this, so a mismatch silently breaks DMs.
 */
export const DM_POW_DIFFICULTY = 20;

/**
 * NIP-13 difficulty mined on the credential-exchange mailbox request (kind 9020) during
 * onboarding. MUST match the relay's `enroll_pow`. Kept lower than DM_POW_DIFFICULTY so the
 * pure-JS miner can complete an enrollment request on-device in a few seconds (a one-time cost),
 * without depending on the native PoW module. The relay still gates it, so spam stays expensive.
 */
export const ENROLL_POW_DIFFICULTY = 12;

/** Auto-lock threshold in milliseconds (PLAN.md §3.5). */
export const AUTO_LOCK_MS = 5 * 60_000; // 5 minutes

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
  'ws://3uuljqeievngydytuwjxviz4wjf3pjajqpxjv722pnjtbym5jq7iayyd.onion';

export const ISSUER_PUBLIC_KEY_B64 =
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAxUmEfNBUkOoB341SDMb2' +
  'mqMPzzBZ47nUJbNMwMyb3YDP7wH6R5JUANvdDkSbFtS80MUul/If/rQfjkPFVgwf' +
  'WU3ulAXHZazNobptg0pO1rYVLoLsTIZnMR0AUsUzqPp66+FWuDWNKEp760PHRIcf' +
  '9C07mMAFFP7QITwWp+mms6PXz9/npf1g7l1w8ke9uHabBLY/KRpKp86b44w+nLfW' +
  'Ht8lFZescFzdq0lu8ad7jEtQLfVtwnZ+YSS4Im2j4eKhticA0Q7uSKacXUnCtS7g' +
  'xIqYCiEtODhzlCcDqInNarbATNqONvRPFR1sswjoYO77EXvrkv08pCpb+ngIifdH' +
  'cQIDAQAB';
