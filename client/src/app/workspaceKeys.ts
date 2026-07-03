/**
 * workspaceKeys — the single source of truth for per-community / per-identity storage-key naming
 * (multi-community silo, see [[stiq-multicommunity-silo]] and PLAN.md §3.3).
 *
 * STIQ lets a member be enrolled in several communities at once and switch between them. A switch
 * changes EVERYTHING — npub, display name, gradient, feed, channels, DMs — with a complete silo:
 * no state from community A ever bleeds into community B. That silo is implemented by namespacing
 * every persisted value under one of two axes:
 *
 *   • SLOT  — the KeyRing slot id (a UUID, one per enrolled identity). Used for identity-bound
 *             SECRETS and per-identity state: the credential, the self display name/gradient, the
 *             DM sent/reaction/blocklist caches, drafts, the self-profile timestamp. The secret
 *             signing key itself is already slot-namespaced by KeyStore (`stiq_privkey_<slotId>`,
 *             see keystore.ts:namespacedSkItem).
 *   • CID   — the community id (the relay onion host, `communityId(relayUrl)`). Used for
 *             RELAY-SCOPED CONTENT: the event cache (its own encrypted DB file per community),
 *             the outbox, joined groups, encrypted-space keys, and the name/gradient "phonebook"
 *             of OTHER members (which is relay-local, not identity-local).
 *
 * A slot maps 1:1 to a community in normal use, but the two axes are kept distinct so the model
 * stays correct if that ever changes. The `LEGACY_*` constants below are the pre-silo global keys;
 * they exist so the one-time migration (app/migration.ts) can copy an existing single-community
 * user's data into slot 0 without loss.
 */

// ── Legacy (pre-silo) global keys — read only by the migration, never written after v1. ──
export const LEGACY_SK_ITEM = 'stiq.identity.sk';
export const LEGACY_RELAY_ITEM = 'stiq.identity.relay';
export const LEGACY_CRED_TOKEN_ITEM = 'stiq.identity.cred.token';
export const LEGACY_CRED_SIG_ITEM = 'stiq.identity.cred.sig';
export const LEGACY_IDENTITY_AT_ITEM = 'stiq.identity.self.at';
export const LEGACY_DISPLAYNAME_SELF = 'stiq.displayName.self';
export const LEGACY_DISPLAYNAME_BOOK = 'stiq.displayName.book.v2';
export const LEGACY_GRADIENT_SELF = 'stiq.gradient.self.v1';
export const LEGACY_GRADIENT_BOOK = 'stiq.gradient.book.v1';
export const LEGACY_DRAFTS = 'stiq:drafts';
export const LEGACY_DM_SENT = 'stiq.dm.sent';
export const LEGACY_DM_REACTIONS = 'stiq.dm.reactions';
export const LEGACY_DM_FAILED_WRAPS = 'stiq.dm.failedWraps';
export const LEGACY_DM_BLOCKLIST = 'stiq_dm_blocklist';
export const LEGACY_OUTBOX = 'stiq.outbox';
export const LEGACY_GROUPS_JOINED = 'stiq.groups.joined';
export const LEGACY_SPACES_ENCRYPTED = 'stiq.spaces.encrypted';
export const LEGACY_EVENTS_CACHE = 'stiq.events.cache';
export const LEGACY_SQLITE_DB = 'stiq-cache.db';
export const LEGACY_SQLITE_DBKEY_ITEM = 'stiq.cache.dbkey';

// ── SLOT-namespaced keys (per identity). ────────────────────────────────────────────────
export const credTokenKey = (slotId: string): string => `stiq_cred_token_${slotId}`;
export const credSigKey = (slotId: string): string => `stiq_cred_sig_${slotId}`;
export const identityRelayKey = (slotId: string): string => `stiq.identity.relay.${slotId}`;
export const identityAtKey = (slotId: string): string => `stiq.identity.self.at.${slotId}`;
export const displayNameSelfKey = (slotId: string): string => `stiq.displayName.self.${slotId}`;
export const gradientSelfKey = (slotId: string): string => `stiq.gradient.self.v1.${slotId}`;
export const draftsKey = (slotId: string): string => `stiq:drafts:${slotId}`;
export const dmSentKey = (slotId: string): string => `stiq.dm.sent.${slotId}`;
export const dmReactionsKey = (slotId: string): string => `stiq.dm.reactions.${slotId}`;
/** SLOT-namespaced negative decrypt cache (undecryptable gift-wrap ids). Public ids only — no plaintext. */
export const dmFailedWrapsKey = (slotId: string): string => `stiq.dm.failedWraps.${slotId}`;
export const dmBlocklistKey = (slotId: string): string => `stiq_dm_blocklist.${slotId}`;

// ── CID-namespaced keys (per community / relay). ─────────────────────────────────────────
export const eventsCacheKey = (cid: string): string => `stiq.events.cache.${cid}`;
export const sqliteDbKeyItem = (cid: string): string => `stiq.cache.dbkey.${cid}`;
export const outboxKey = (cid: string): string => `stiq.outbox.${cid}`;
export const displayNameBookKey = (cid: string): string => `stiq.displayName.book.v2.${cid}`;
export const gradientBookKey = (cid: string): string => `stiq.gradient.book.v1.${cid}`;
export const groupsJoinedKey = (cid: string): string => `stiq.groups.joined.${cid}`;
export const spacesEncryptedKey = (cid: string): string => `stiq.spaces.encrypted.${cid}`;

/**
 * Per-community SQLCipher database FILE name. The community id is an onion host
 * (`[a-z2-7]{56}.onion`); the dot is replaced so the file name stays a single clean token, and
 * any other unexpected character is stripped defensively. Sanitisation is centralised here so the
 * store, the migration (which renames the legacy `stiq-cache.db`), and `removeCommunity` (which
 * deletes the file) all agree on the exact name.
 */
export const sqliteDbFile = (cid: string): string =>
  `stiq-cache-${cid.replace(/[^a-z0-9]+/gi, '_')}.db`;
