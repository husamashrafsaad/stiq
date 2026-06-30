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
 * Feature flag: sync the feed via NIP-77 Negentropy reconciliation (pull only the missing-id
 * delta) instead of the incremental-`since` REQ. The relay advertises NIP-77; the client falls
 * back automatically to the legacy plan on any reconciliation error, so this is safe to toggle.
 * Default OFF until validated on-device (Phase B); flip to true to enable reconciled sync.
 */
export const NEGENTROPY_SYNC = true as boolean;

/**
 * Whether this build's relay supports NIP-29 relay-managed groups. Gates the "Managed group"
 * option in the channel creator. The single baked-in stiq relay implements and advertises
 * NIP-29 (deployed Phase D), so this is true; a build pointed at a relay without NIP-29 would
 * set it false and only offer open NIP-53 channels.
 */
export const RELAY_SUPPORTS_NIP29 = true as boolean;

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

/**
 * Organizer Nostr public key (npub) — the moderation root of trust (PLAN.md §3.4).
 * The organizer dashboard (issuer/) holds the matching secret key and publishes the dynamic
 * moderator roster + rate-limit policy as kind-30078 events signed by this key. Empty until a
 * community generates its organizer key; when empty the client falls back to MODERATOR_NPUBS.
 */
export const ORGANIZER_NPUB =
  'npub1f6wxpd869rgm2j88mqaxkr2mjgk8p9tf62taw5elanvqre82s5qszxwhll';

export const ISSUER_PUBLIC_KEY_B64 =
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAxUmEfNBUkOoB341SDMb2' +
  'mqMPzzBZ47nUJbNMwMyb3YDP7wH6R5JUANvdDkSbFtS80MUul/If/rQfjkPFVgwf' +
  'WU3ulAXHZazNobptg0pO1rYVLoLsTIZnMR0AUsUzqPp66+FWuDWNKEp760PHRIcf' +
  '9C07mMAFFP7QITwWp+mms6PXz9/npf1g7l1w8ke9uHabBLY/KRpKp86b44w+nLfW' +
  'Ht8lFZescFzdq0lu8ad7jEtQLfVtwnZ+YSS4Im2j4eKhticA0Q7uSKacXUnCtS7g' +
  'xIqYCiEtODhzlCcDqInNarbATNqONvRPFR1sswjoYO77EXvrkv08pCpb+ngIifdH' +
  'cQIDAQAB';

// ── Media & links (PLAN.md §3.2 — all remote bytes go through Tor, never the OS stack) ──

/**
 * Blossom media server used for OUTBOUND image uploads (Tier 3). Empty string disables
 * uploads (the composer hides the image button). Set this to a Blossom server's base URL —
 * an `.onion` host is strongly preferred so uploads/downloads never touch a Tor exit node.
 * The relay itself NEVER stores media; images live on this third-party content-addressed
 * store and are referenced from posts via NIP-94 `imeta` tags (sha256-pinned).
 */
export const MEDIA_BLOSSOM_ENDPOINT = '' as const;

/**
 * If true, the client refuses to fetch or upload media from/to a non-`.onion` host
 * (no Tor-exit egress for media at all). If false, clearnet media is allowed but the UI
 * warns that opening it leaves the Tor network via an exit node.
 */
export const REQUIRE_ONION_MEDIA = false as const;

/** Hard ceiling on any single media fetch/upload. Enforced at the Tor-fetch chokepoint. */
export const MEDIA_MAX_BYTES = 5 * 1024 * 1024; // 5 MB

/** The only image types the client will decode/render. A response of any other type is dropped. */
export const MEDIA_ALLOWED_MIME = ['image/jpeg', 'image/png', 'image/webp'] as const;

/** Connect+read deadline for a media or reader-mode fetch over Tor. */
export const MEDIA_FETCH_TIMEOUT_MS = 30_000;

/**
 * Link opening. The live full page, loaded over Tor (Android WebView pointed at Tor's
 * HTTPTunnelPort), is the PRIMARY renderer — JS on, so most sites work. Reader-mode (fetch
 * over Tor → render extracted text only, no live page, no subresource fetches) is the
 * automatic FALLBACK when the Tor proxy is unavailable, and the only mode on iOS (WKWebView
 * can't be SOCKS-proxied). READER_MODE_DEFAULT is a kill-switch: set it true to force every
 * link back to reader-only (e.g. if full-page rendering is ever deemed too risky).
 */
export const READER_MODE_DEFAULT = false as const;
export const ALLOW_FULL_PAGE_WEBVIEW = true as const;

/** Max redirect hops followed (over Tor) when resolving a link's final destination. */
export const LINK_MAX_REDIRECTS = 3;
