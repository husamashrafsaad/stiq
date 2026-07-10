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
 * Feature flag: ADDITIONALLY reconcile the feed via NIP-77 Negentropy (fetch only the missing-id
 * delta) as a warm-cache gap-repair pass layered on top of the standing live feed REQ.
 *
 * The live feed REQ (subscriptionPlan's `feed` subscription) ALWAYS runs, regardless of this flag
 * — it is the feed's primary delivery mechanism: a Nostr REQ carrying a `since`/`limit` returns its
 * initial page and then STAYS OPEN, streaming every new matching event as it's published. This
 * flag only gates a SEPARATE reconciliation session, opened on its own subId (`feed-neg`, distinct
 * from the live REQ's `feed` subId so the two never share EVENT/EOSE/pendingSubs bookkeeping), run
 * only when the cache is WARM (never on a cold cache — see COLD_FEED_LIMIT). It exists to catch
 * anything the live REQ's window might have missed (e.g. a dropped frame across a reconnect gap).
 * The relay advertises NIP-77; the client falls back automatically to a legacy REQ on any
 * reconciliation error, so this is safe to toggle.
 */
export const NEGENTROPY_SYNC = true as boolean;

/**
 * Newest-N bound applied to a standing live subscription (the feed REQ, and a fresh NIP-29 group's
 * chat resubscription) when the local cache is COLD — i.e. we hold no cached high-water mark for
 * that surface yet. A Nostr REQ carrying a `limit` returns the newest N events first and then
 * STAYS OPEN, streaming anything published after — so one bounded REQ both avoids downloading a
 * community's entire history oldest-first on a fresh device, and doubles as the live delivery tail
 * (the same subscription is how new posts/comments/messages arrive going forward). 50 is a product
 * choice: enough recent context on first load without a multi-minute, oldest-first backfill.
 */
export const COLD_FEED_LIMIT = 50;

/**
 * Page size for the on-demand, one-shot scroll-back REQ (RelayClient.requestOlder), shared by the
 * feed/channel/group surfaces: `{...filter, until: <oldest locally-known created_at>, limit:
 * OLDER_PAGE_LIMIT}`. Kept equal to COLD_FEED_LIMIT so a manual "load older" page is the same size
 * as the initial cold page.
 */
export const OLDER_PAGE_LIMIT = 50;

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
 * No community is baked into the build. Every community-specific value — which relay to talk
 * to, which issuer to trust, and which organizer key roots moderation — is carried in the
 * `stiq:join:1:…` invite code (see onboarding/join.ts), parsed into a `Community`, and persisted
 * as the active `EnrolledCommunity` (communities/communityStore.ts). The runtime reads those
 * live values; the constants below are ONLY empty fallbacks for the un-enrolled state.
 *
 * RELAY_ONION_WS: relay-URL fallback used before the member has joined anything. Empty means an
 * un-enrolled app opens no relay connection (it has no community yet); the real relay comes from
 * the active community at enrollment. A white-label single-community build MAY set this, but the
 * default ships blank so nothing community-specific is hardcoded.
 */
export const RELAY_ONION_WS = '';

/**
 * Organizer Nostr public key (npub) fallback — the moderation root of trust (PLAN.md §3.4).
 * Normally EMPTY: the trust root is the organizer carried in the join code (`op`), stored on the
 * active community as `organizerPubkey` and resolved live by AppRuntime. When empty (and no
 * community is active) the client falls back to MODERATOR_NPUBS. A white-label build MAY pin an
 * organizer here, but the default ships blank.
 */
export const ORGANIZER_NPUB = '';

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
