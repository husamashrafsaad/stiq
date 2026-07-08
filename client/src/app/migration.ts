/**
 * One-time migration: pre-silo single-community install → the per-community "slot" model.
 *
 * Before the multi-community silo ([[stiq-multicommunity-silo]]), a member's identity key,
 * credential, relay, display name, gradient, drafts, and DM caches all lived under GLOBAL storage
 * keys. The silo namespaces them per identity slot / per community id. This module copies an
 * existing member's data into the namespace of their (single) active community's slot so the
 * upgraded app finds it exactly where the new code looks — with NO data loss.
 *
 * Guarantees:
 *  - **Copy, never move.** The legacy global keys are left in place. The identity's signing key is
 *    reconstructable from them, so even a bug in the new namespaced path can't strand the user.
 *  - **Idempotent.** Guarded by a `stiq.migrated.v1` flag AND every copy is skip-if-present, so a
 *    re-run (or a partial run that crashed) never clobbers newer namespaced data.
 *  - **Event cache is NOT migrated.** The cache is reconstructable from the relay; it re-syncs on
 *    first connect into the new per-community DB file. (Keys/credential/name/gradient/DMs — the
 *    non-reconstructable state — ARE migrated.)
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as nip19 from 'nostr-tools/nip19';
import {KeyStore, type SecureStorage} from '../keys/keystore';
import {namespacedSkItem} from '../keys/keystore';
import {KeyRing, newSlotId} from '../keys/keyRing';
import {CommunityStore, communityId} from '../communities/communityStore';
import {
  LEGACY_SK_ITEM,
  LEGACY_RELAY_ITEM,
  LEGACY_CRED_TOKEN_ITEM,
  LEGACY_CRED_SIG_ITEM,
  LEGACY_IDENTITY_AT_ITEM,
  LEGACY_DISPLAYNAME_SELF,
  LEGACY_DISPLAYNAME_BOOK,
  LEGACY_GRADIENT_SELF,
  LEGACY_GRADIENT_BOOK,
  LEGACY_DRAFTS,
  LEGACY_DM_SENT,
  LEGACY_DM_REACTIONS,
  LEGACY_DM_FAILED_WRAPS,
  LEGACY_DM_BLOCKLIST,
  LEGACY_OUTBOX,
  LEGACY_SQLITE_DBKEY_ITEM,
  LEGACY_EVENTS_CACHE,
  LEGACY_GROUPS_JOINED,
  LEGACY_SPACES_ENCRYPTED,
  credTokenKey,
  credSigKey,
  identityRelayKey,
  identityAtKey,
  displayNameSelfKey,
  displayNameBookKey,
  gradientSelfKey,
  gradientBookKey,
  draftsKey,
  dmSentKey,
  dmReactionsKey,
  groupsJoinedKey,
  spacesEncryptedKey,
} from './workspaceKeys';

const MIGRATED_FLAG = 'stiq.migrated.v1';

/** Copy `from`→`to` in SecureStorage only when `to` is absent (skip-if-present, so it's idempotent). */
async function copyIfAbsent(storage: SecureStorage, from: string, to: string): Promise<void> {
  if ((await storage.getItem(to)) !== null) return;
  const value = await storage.getItem(from);
  if (value !== null) await storage.setItem(to, value);
}

/** Same as copyIfAbsent, for the AsyncStorage-backed sets (joined groups, encrypted spaces). */
async function copyAsyncIfAbsent(from: string, to: string): Promise<void> {
  try {
    if ((await AsyncStorage.getItem(to)) !== null) return;
    const value = await AsyncStorage.getItem(from);
    if (value !== null) await AsyncStorage.setItem(to, value);
  } catch {
    // best effort — a missing group/space list just means the community starts without it
  }
}

/**
 * Run the legacy→slot migration once. Safe to call on every launch: it no-ops after the first
 * successful run (flag) and every individual copy is skip-if-present. Never throws — a migration
 * failure must not brick startup, so it swallows errors and leaves the legacy keys intact.
 */
export async function migrateToSlots(
  storage: SecureStorage,
  keyRing: KeyRing,
  communities: CommunityStore,
): Promise<void> {
  try {
    if ((await storage.getItem(MIGRATED_FLAG)) === '1') return;

    const legacySk = await storage.getItem(LEGACY_SK_ITEM);
    if (!legacySk) {
      // Fresh install (or never enrolled with the pre-silo build): nothing to migrate.
      await storage.setItem(MIGRATED_FLAG, '1');
      return;
    }

    // Resolve the target slot + community. If a slot already exists (enrolled with an intermediate
    // build that namespaced the KEY but not the credential/name/gradient), backfill THAT slot;
    // otherwise mint slot 0 for the single legacy identity.
    const legacyRelay = (await storage.getItem(LEGACY_RELAY_ITEM)) ?? '';
    const existing = await keyRing.listSlots();
    const activeSlotId = await keyRing.getActiveSlotId();
    let slotId = activeSlotId ?? existing[0]?.id;
    const cid = communityId(
      slotId ? (existing.find(s => s.id === slotId)?.relayUrl ?? legacyRelay) : legacyRelay,
    );

    if (!slotId) {
      // Case A — no slot yet: create slot 0 from the legacy key.
      slotId = newSlotId();
      // Copy the raw secret key hex into the slot's namespace (the legacy hex stays put as a safety net).
      await copyIfAbsent(storage, LEGACY_SK_ITEM, namespacedSkItem(slotId));
      let npub = '';
      try {
        npub = nip19.npubEncode(await new KeyStore(storage).publicKey());
      } catch {
        // leave npub blank if the legacy key can't be read; the switcher falls back to the label
      }
      const active = await communities.active();
      await keyRing.addSlot({
        id: slotId,
        communityName: active?.name ?? active?.organizerLabel ?? 'Community',
        relayUrl: legacyRelay,
        enrolledAt: Math.floor(Date.now() / 1000),
        npub,
      });
      if (active) await communities.setActive(active.id);
    } else {
      // Case B — slot exists: ensure its signing key is present in the namespace too.
      await copyIfAbsent(storage, LEGACY_SK_ITEM, namespacedSkItem(slotId));
    }

    // Backfill every per-slot secret / identity value from the legacy globals.
    await copyIfAbsent(storage, LEGACY_CRED_TOKEN_ITEM, credTokenKey(slotId));
    await copyIfAbsent(storage, LEGACY_CRED_SIG_ITEM, credSigKey(slotId));
    await copyIfAbsent(storage, LEGACY_RELAY_ITEM, identityRelayKey(slotId));
    await copyIfAbsent(storage, LEGACY_IDENTITY_AT_ITEM, identityAtKey(slotId));
    await copyIfAbsent(storage, LEGACY_DISPLAYNAME_SELF, displayNameSelfKey(slotId));
    await copyIfAbsent(storage, LEGACY_GRADIENT_SELF, gradientSelfKey(slotId));
    await copyIfAbsent(storage, LEGACY_DRAFTS, draftsKey(slotId));
    await copyIfAbsent(storage, LEGACY_DM_SENT, dmSentKey(slotId));
    await copyIfAbsent(storage, LEGACY_DM_REACTIONS, dmReactionsKey(slotId));

    // Backfill the per-community (relay-scoped) values.
    await copyIfAbsent(storage, LEGACY_DISPLAYNAME_BOOK, displayNameBookKey(cid));
    await copyIfAbsent(storage, LEGACY_GRADIENT_BOOK, gradientBookKey(cid));
    await copyAsyncIfAbsent(LEGACY_GROUPS_JOINED, groupsJoinedKey(cid));
    await copyAsyncIfAbsent(LEGACY_SPACES_ENCRYPTED, spacesEncryptedKey(cid));
    // Note: the outbox (pending sends) intentionally stays on the legacy key until reload — a stale
    // pending send is low-value and will simply not resend; the event cache re-syncs from the relay.

    await storage.setItem(MIGRATED_FLAG, '1');
  } catch {
    // Never brick startup on a migration error. Legacy keys are untouched, so a later launch retries.
  }
}

/**
 * Remove the pre-silo legacy global secrets that {@link migrateToSlots} deliberately COPIES but
 * never moves (its "Copy, never move" safety net). The duress-PIN wipe and the Settings emergency
 * kill switch call this so an upgraded install doesn't leave the raw identity private key
 * (`LEGACY_SK_ITEM` = `stiq.identity.sk`) plus the legacy credential/relay/name/DM material sitting
 * in secure storage after a supposed "fresh install" wipe (security finding #18). Best-effort per
 * key: a single failure must not abort the rest of the wipe. Also drops `MIGRATED_FLAG` so a later
 * launch re-runs the (now no-op) migration cleanly.
 */
export async function wipeLegacyGlobals(storage: SecureStorage): Promise<void> {
  const secureKeys = [
    LEGACY_SK_ITEM,
    LEGACY_RELAY_ITEM,
    LEGACY_CRED_TOKEN_ITEM,
    LEGACY_CRED_SIG_ITEM,
    LEGACY_IDENTITY_AT_ITEM,
    LEGACY_DISPLAYNAME_SELF,
    LEGACY_DISPLAYNAME_BOOK,
    LEGACY_GRADIENT_SELF,
    LEGACY_GRADIENT_BOOK,
    LEGACY_DRAFTS,
    LEGACY_DM_SENT,
    LEGACY_DM_REACTIONS,
    LEGACY_DM_FAILED_WRAPS,
    LEGACY_OUTBOX,
    LEGACY_SQLITE_DBKEY_ITEM,
    MIGRATED_FLAG,
  ];
  for (const key of secureKeys) {
    try {
      await storage.removeItem(key);
    } catch {
      // best effort — keep wiping the rest
    }
  }
  // The AsyncStorage-backed legacy state: joined groups, encrypted-space keys, the old event cache,
  // and the DM blocklist. LEGACY_DM_BLOCKLIST (`stiq_dm_blocklist`) is AsyncStorage-backed (see
  // dm/blocklist.ts) — removing it via SecureStorage is a silent no-op (finding M3), so it MUST be
  // dropped through the AsyncStorage API here.
  for (const key of [
    LEGACY_GROUPS_JOINED,
    LEGACY_SPACES_ENCRYPTED,
    LEGACY_EVENTS_CACHE,
    LEGACY_DM_BLOCKLIST,
  ]) {
    try {
      await AsyncStorage.removeItem(key);
    } catch {
      // best effort
    }
  }
}
