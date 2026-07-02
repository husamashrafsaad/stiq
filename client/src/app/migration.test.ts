import {generateSecretKey, getPublicKey} from 'nostr-tools/pure';
import {nip19} from 'nostr-tools';
import {bytesToHex} from '../util/hex';
import {InMemorySecureStorage} from '../keys/keystore';
import {namespacedSkItem} from '../keys/keystore';
import {Identity} from '../keys/identity';
import {KeyRing} from '../keys/keyRing';
import {CommunityStore, communityId} from '../communities/communityStore';
import {migrateToSlots} from './migration';
import {
  LEGACY_SK_ITEM,
  LEGACY_RELAY_ITEM,
  LEGACY_CRED_TOKEN_ITEM,
  LEGACY_CRED_SIG_ITEM,
  LEGACY_DISPLAYNAME_SELF,
  LEGACY_GRADIENT_SELF,
  credTokenKey,
  credSigKey,
  displayNameSelfKey,
  gradientSelfKey,
} from './workspaceKeys';

const RELAY = `ws://${'a'.repeat(56)}.onion`;

/** Seed a pre-silo single-community install: legacy global keys + a community in the list. */
async function seedLegacyInstall(storage: InMemorySecureStorage): Promise<{sk: Uint8Array; pubkey: string}> {
  const sk = generateSecretKey();
  await storage.setItem(LEGACY_SK_ITEM, bytesToHex(sk));
  await storage.setItem(LEGACY_RELAY_ITEM, RELAY);
  await storage.setItem(LEGACY_CRED_TOKEN_ITEM, 'dG9rZW4=');
  await storage.setItem(LEGACY_CRED_SIG_ITEM, 'c2ln');
  await storage.setItem(LEGACY_DISPLAYNAME_SELF, 'Quiet River');
  await storage.setItem(LEGACY_GRADIENT_SELF, JSON.stringify({type: 'linear', angle: 120, stops: ['#7cb2ff', '#b89aff']}));
  // The enrolled user already has the community recorded (enrollment upserts it).
  const communities = new CommunityStore(storage);
  await communities.upsert({id: communityId(RELAY), relayUrl: RELAY, issuerPublicKey: 'aXNz', name: 'Test Community'});
  return {sk, pubkey: getPublicKey(sk)};
}

describe('migrateToSlots (pre-silo → slot model)', () => {
  it('creates slot 0 that signs identically to the legacy key, backfills namespaced data, keeps legacy keys', async () => {
    const storage = new InMemorySecureStorage();
    const {pubkey} = await seedLegacyInstall(storage);
    const keyRing = new KeyRing(storage);
    const communities = new CommunityStore(storage);

    await migrateToSlots(storage, keyRing, communities);

    // A slot was created and made active.
    const slots = await keyRing.listSlots();
    expect(slots).toHaveLength(1);
    const slotId = slots[0]!.id;
    expect(await keyRing.getActiveSlotId()).toBe(slotId);
    expect(slots[0]!.npub).toBe(nip19.npubEncode(pubkey));

    // The slot's Identity signs with the SAME key as the legacy install.
    const info = await new Identity(storage, slotId).info();
    expect(info.pubkey).toBe(pubkey);

    // Secrets + identity values were copied into the slot's namespace.
    expect(await storage.getItem(namespacedSkItem(slotId))).toBe(await storage.getItem(LEGACY_SK_ITEM));
    expect(await storage.getItem(credTokenKey(slotId))).toBe('dG9rZW4=');
    expect(await storage.getItem(credSigKey(slotId))).toBe('c2ln');
    expect(await storage.getItem(displayNameSelfKey(slotId))).toBe('Quiet River');
    expect(await storage.getItem(gradientSelfKey(slotId))).toBeTruthy();

    // COPY-not-move: the legacy keys are still present (safety net).
    expect(await storage.getItem(LEGACY_SK_ITEM)).toBeTruthy();
    expect(await storage.getItem(LEGACY_CRED_TOKEN_ITEM)).toBe('dG9rZW4=');
  });

  it('is idempotent — a second run creates no new slot and clobbers nothing', async () => {
    const storage = new InMemorySecureStorage();
    await seedLegacyInstall(storage);
    const keyRing = new KeyRing(storage);
    const communities = new CommunityStore(storage);

    await migrateToSlots(storage, keyRing, communities);
    const slotId = (await keyRing.listSlots())[0]!.id;
    const credAfterFirst = await storage.getItem(credTokenKey(slotId));

    await migrateToSlots(storage, keyRing, communities);
    expect(await keyRing.listSlots()).toHaveLength(1);
    expect(await storage.getItem(credTokenKey(slotId))).toBe(credAfterFirst);
  });

  it('no-ops on a fresh install (no legacy key)', async () => {
    const storage = new InMemorySecureStorage();
    const keyRing = new KeyRing(storage);
    const communities = new CommunityStore(storage);

    await migrateToSlots(storage, keyRing, communities);
    expect(await keyRing.listSlots()).toHaveLength(0);
  });
});
