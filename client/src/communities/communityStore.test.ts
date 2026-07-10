import {CommunityStore, communityId, toEnrolledCommunity, normalizeEnrolledCommunity} from './communityStore';
import {InMemorySecureStorage} from '../keys/keystore';
import type {Community} from '../onboarding/community';
import {walletKeyFingerprint} from '../blind/wallet';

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

  it('a re-join whose code lacks communityKey does NOT erase a stored shared key', async () => {
    // First join carried the v3 shared community key…
    const store = new CommunityStore(new InMemorySecureStorage());
    await store.upsert(toEnrolledCommunity({...COMM_A, communityKey: 'CKBASE64=='}));
    expect((await store.active())?.communityKey).toBe('CKBASE64==');
    // …a later re-join of the SAME community with a code that carried NO key (v2/dashboard) must NOT
    // wipe it — losing the key silently downgrades every blind post to non-blind (reported Bug 1).
    await store.upsert(toEnrolledCommunity({...COMM_A})); // COMM_A has no communityKey
    expect((await store.active())?.communityKey).toBe('CKBASE64==');
  });

  it('a re-join lacking tagPolicy does NOT erase a live-learned tagPolicy', async () => {
    const store = new CommunityStore(new InMemorySecureStorage());
    await store.upsert(
      toEnrolledCommunity({
        ...COMM_A,
        tagPolicy: {communityTags: ['news'], pinCommunityTags: true, allowMemberTags: true, maxTags: 5, tagScopes: {}},
      }),
    );
    await store.upsert(toEnrolledCommunity({...COMM_A})); // no tagPolicy on the re-join code
    expect((await store.active())?.tagPolicy?.maxTags).toBe(5);
  });

  it('an explicit communityKey: undefined on upsert cannot erase a stored key (guard)', async () => {
    const store = new CommunityStore(new InMemorySecureStorage());
    await store.upsert(toEnrolledCommunity({...COMM_A, communityKey: 'SECRET=='}));
    // A hand-built record with an explicit undefined (bypassing toEnrolledCommunity's omission).
    await store.upsert({id: communityId(ONION_A), relayUrl: ONION_A, issuerPublicKey: 'KEYA', communityKey: undefined});
    expect((await store.active())?.communityKey).toBe('SECRET==');
  });

  it('toEnrolledCommunity omits absent optional fields (no undefined keys to clobber with)', () => {
    const minimal = toEnrolledCommunity({relayUrl: ONION_A, issuerPublicKey: 'KEYA'});
    expect('communityKey' in minimal).toBe(false);
    expect('tagPolicy' in minimal).toBe(false);
    expect('organizerPubkey' in minimal).toBe(false);
    // Present fields are still carried.
    const full = toEnrolledCommunity({...COMM_A, communityKey: 'CK=='});
    expect(full.communityKey).toBe('CK==');
    expect(full.organizerPubkey).toBe('a'.repeat(64));
  });

  it('memoizes list()/activeId() within a session — repeat calls do not re-read storage', async () => {
    const storage = new InMemorySecureStorage();
    const store = new CommunityStore(storage);
    await store.upsert(toEnrolledCommunity(COMM_A));

    const getItemSpy = jest.spyOn(storage, 'getItem');
    // Several reads with nothing mutating storage in between — only the FIRST of each should hit storage.
    await store.list();
    await store.list();
    await store.activeId();
    await store.activeId();
    await store.active(); // active() composes activeId()+list(), both already warm
    expect(getItemSpy).toHaveBeenCalledTimes(2); // one list() read + one activeId() read, both memoized after

    getItemSpy.mockRestore();
  });

  it('a mutation invalidates the memo — the very next read observes the write', async () => {
    const storage = new InMemorySecureStorage();
    const store = new CommunityStore(storage);
    await store.upsert(toEnrolledCommunity(COMM_A));
    // Warm the memo.
    expect((await store.list()).length).toBe(1);
    expect(await store.activeId()).toBe(communityId(ONION_A));

    // upsert a second community — must invalidate both memos.
    await store.upsert(toEnrolledCommunity({relayUrl: ONION_B, issuerPublicKey: 'KEYB'}));
    expect((await store.list()).length).toBe(2);
    expect(await store.activeId()).toBe(communityId(ONION_B));

    // setActive alone invalidates just the id memo, without touching the list memo's content.
    await store.setActive(communityId(ONION_A));
    expect(await store.activeId()).toBe(communityId(ONION_A));
    expect((await store.active())?.relayUrl).toBe(ONION_A);

    // remove invalidates both; clear resets to the fresh-instance state.
    await store.remove(communityId(ONION_B));
    expect((await store.list()).length).toBe(1);
    await store.clear();
    expect(await store.list()).toEqual([]);
    expect(await store.activeId()).toBeNull();
  });

  it('upsert never mutates a previously-returned list() reference (no shared-array aliasing)', async () => {
    const storage = new InMemorySecureStorage();
    const store = new CommunityStore(storage);
    await store.upsert(toEnrolledCommunity(COMM_A));
    const first = await store.list(); // memoized reference
    expect(first.length).toBe(1);

    await store.upsert(toEnrolledCommunity({relayUrl: ONION_B, issuerPublicKey: 'KEYB'}));

    // The array a caller captured before the mutation must be unaffected by it.
    expect(first.length).toBe(1);
    expect((await store.list()).length).toBe(2);
  });

  it('repairs an old-shape persisted community (tagPolicy w/o tagScopes, labels w/o appliesTo)', async () => {
    // Simulate a record written by an app version from before per-post-type scoping shipped: the
    // stored tagPolicy has no `tagScopes` and labels have no `appliesTo`. Reading it raw crashed
    // the composer at launch. The store must normalize both on read.
    const storage = new InMemorySecureStorage();
    const id = communityId(ONION_A);
    const oldRecord = {
      id,
      relayUrl: ONION_A,
      issuerPublicKey: 'KEYA',
      tagPolicy: {communityTags: ['news'], pinCommunityTags: true, allowMemberTags: true, maxTags: 0},
      labels: [{id: 'insight', name: 'Insight', color: '#6f90c0', order: 0}],
    };
    await storage.setItem('stiq.communities.list', JSON.stringify([oldRecord]));
    await storage.setItem('stiq.communities.active', id);

    const store = new CommunityStore(storage);
    const active = await store.active();
    expect(active?.tagPolicy?.tagScopes).toEqual({});
    expect(active?.labels?.[0]?.appliesTo).toBe('all');
    // The repaired policy no longer throws on the computed lookup that crashed render.
    expect(() => active?.tagPolicy?.tagScopes['news']).not.toThrow();
  });
});

// join-code v2: relay-independent identity (cid → identityKey), deferred enrollment key, and
// tolerated mirror list — see FEATURE_3_4_BUILD_CONTRACT.md.
describe('EnrolledCommunity — v2 identity + deferred issuer key', () => {
  it('toEnrolledCommunity OMITS issuerPublicKey when the community carries the "" deferred sentinel', () => {
    const deferred = toEnrolledCommunity({relayUrl: ONION_A, issuerPublicKey: '', cid: 'a'.repeat(16)});
    expect('issuerPublicKey' in deferred).toBe(false);
    expect(deferred.identityKey).toBe('a'.repeat(16));
  });

  it('toEnrolledCommunity copies cid → identityKey, plus relays and advisoryExpiry', () => {
    const relays = [{url: ONION_A, onionAuthKey: null}, {url: ONION_B, onionAuthKey: 'A'.repeat(52)}];
    const out = toEnrolledCommunity({
      relayUrl: ONION_A,
      issuerPublicKey: 'KEYA',
      cid: 'deadbeefdeadbeef',
      relays,
      advisoryExpiry: 1999999999,
    });
    expect(out.identityKey).toBe('deadbeefdeadbeef');
    expect(out.relays).toEqual(relays);
    expect(out.advisoryExpiry).toBe(1999999999);
  });

  it('toEnrolledCommunity omits identityKey/relays/advisoryExpiry when the community lacks them', () => {
    const out = toEnrolledCommunity({relayUrl: ONION_A, issuerPublicKey: 'KEYA'});
    expect('identityKey' in out).toBe(false);
    expect('relays' in out).toBe(false);
    expect('advisoryExpiry' in out).toBe(false);
  });

  it('D1 migrator: backfills identityKey from a resolved issuerPublicKey when absent', () => {
    const legacy = {id: communityId(ONION_A), relayUrl: ONION_A, issuerPublicKey: 'KEYA'};
    const normalized = normalizeEnrolledCommunity(legacy);
    expect(normalized.identityKey).toBe(walletKeyFingerprint('KEYA'));
  });

  it('D1 migrator: leaves an already-set identityKey untouched', () => {
    const record = {id: communityId(ONION_A), relayUrl: ONION_A, issuerPublicKey: 'KEYA', identityKey: 'preexisting'};
    const normalized = normalizeEnrolledCommunity(record);
    expect(normalized.identityKey).toBe('preexisting');
  });

  it('D1 migrator: stays undefined when there is no issuerPublicKey to derive from (still-deferred community)', () => {
    const record = {id: communityId(ONION_A), relayUrl: ONION_A};
    const normalized = normalizeEnrolledCommunity(record);
    expect(normalized.identityKey).toBeUndefined();
  });

  it('a re-join whose code still defers ik does NOT erase an already-resolved issuerPublicKey/identityKey', async () => {
    const store = new CommunityStore(new InMemorySecureStorage());
    await store.upsert(toEnrolledCommunity({relayUrl: ONION_A, issuerPublicKey: 'KEYA', cid: walletKeyFingerprint('KEYA')}));
    expect((await store.active())?.issuerPublicKey).toBe('KEYA');
    // Re-join with a v2 code that hasn't resolved the key yet (issuerPublicKey === '' sentinel;
    // toEnrolledCommunity omits both issuerPublicKey and identityKey for this record).
    await store.upsert(toEnrolledCommunity({relayUrl: ONION_A, issuerPublicKey: ''}));
    const active = await store.active();
    expect(active?.issuerPublicKey).toBe('KEYA');
    expect(active?.identityKey).toBe(walletKeyFingerprint('KEYA'));
  });

  it('storage id stays the onion host even once identityKey (cid) is known — no orphaned silo', async () => {
    const store = new CommunityStore(new InMemorySecureStorage());
    await store.upsert(toEnrolledCommunity({relayUrl: ONION_A, issuerPublicKey: 'KEYA', cid: 'cafecafecafecafe'}));
    const active = await store.active();
    expect(active?.id).toBe(communityId(ONION_A));
    expect(active?.identityKey).toBe('cafecafecafecafe');
  });
});
