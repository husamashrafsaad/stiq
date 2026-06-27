import {CommunityStore, communityId, toEnrolledCommunity} from './communityStore';
import {InMemorySecureStorage} from '../keys/keystore';
import type {Community} from '../onboarding/community';

const ONION_A = `ws://${'a'.repeat(56)}.onion`;
const ONION_B = `ws://${'b'.repeat(56)}.onion`;

const COMM_A: Community = {
  relayUrl: ONION_A,
  issuerPublicKey: 'KEYA',
  name: 'Community A',
  organizerLabel: 'Alice',
  organizerPubkey: 'a'.repeat(64),
};

describe('communityId', () => {
  it('derives the onion host and ignores scheme/path', () => {
    expect(communityId(`${ONION_A}/?x=1`)).toBe(`${'a'.repeat(56)}.onion`);
    expect(communityId(ONION_A)).toBe(communityId(`wss://${'a'.repeat(56)}.onion`));
  });
});

describe('CommunityStore', () => {
  it('upserts and activates, then reads back active', async () => {
    const store = new CommunityStore(new InMemorySecureStorage());
    await store.upsert(toEnrolledCommunity(COMM_A));
    const active = await store.active();
    expect(active?.relayUrl).toBe(ONION_A);
    expect(active?.organizerLabel).toBe('Alice');
    expect(await store.activeRelayUrl('fallback')).toBe(ONION_A);
  });

  it('treats the same relay as one community (dedup on id) but updates organizer', async () => {
    const store = new CommunityStore(new InMemorySecureStorage());
    await store.upsert(toEnrolledCommunity(COMM_A));
    // second organizer on the SAME relay
    await store.upsert(
      toEnrolledCommunity({...COMM_A, organizerLabel: 'Bob', issuerPublicKey: 'KEYB'}),
    );
    const list = await store.list();
    expect(list.length).toBe(1);
    expect(list[0]?.organizerLabel).toBe('Bob');
  });

  it('holds multiple distinct communities and switches active', async () => {
    const store = new CommunityStore(new InMemorySecureStorage());
    await store.upsert(toEnrolledCommunity(COMM_A));
    await store.upsert(toEnrolledCommunity({relayUrl: ONION_B, issuerPublicKey: 'KEYB'}));
    expect((await store.list()).length).toBe(2);
    expect((await store.active())?.relayUrl).toBe(ONION_B); // last upsert is active
    await store.setActive(communityId(ONION_A));
    expect((await store.active())?.relayUrl).toBe(ONION_A);
  });

  it('falls back to the default relay when nothing is enrolled', async () => {
    const store = new CommunityStore(new InMemorySecureStorage());
    expect(await store.activeRelayUrl('ws://default.onion')).toBe('ws://default.onion');
  });

  it('remove reassigns active and clear wipes everything', async () => {
    const store = new CommunityStore(new InMemorySecureStorage());
    await store.upsert(toEnrolledCommunity(COMM_A));
    await store.upsert(toEnrolledCommunity({relayUrl: ONION_B, issuerPublicKey: 'KEYB'}));
    await store.remove(communityId(ONION_B));
    expect((await store.active())?.relayUrl).toBe(ONION_A);
    await store.clear();
    expect(await store.list()).toEqual([]);
    expect(await store.active()).toBeNull();
  });
});
