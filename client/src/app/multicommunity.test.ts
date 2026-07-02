import {AppRuntime} from './AppRuntime';
import {InMemorySecureStorage} from '../keys/keystore';
import {InMemoryEventStore, SwappableEventStore, type EventStore} from '../nostr/store';
import {Enrollment} from '../onboarding/enrollment';
import {MockBlindRsa} from '../onboarding/blindrsa';
import {communityId} from '../communities/communityStore';
import type {Session} from '../onboarding/enrollment';

const identityHash = async (d: Uint8Array) => d;
const RELAY_A = `ws://${'a'.repeat(56)}.onion`;
const RELAY_B = `ws://${'b'.repeat(56)}.onion`;

/** A real enrollment Session bound to a specific community relay (→ a distinct community id). */
async function makeSessionFor(relayUrl: string): Promise<Session> {
  const {enrollment} = await Enrollment.begin(
    {relayUrl, issuerPublicKey: 'aXNz'},
    new MockBlindRsa(),
    'STIQ-TEST-0001',
  );
  const result = await enrollment.complete('stiq:cred-resp:1;AQIDBA==');
  if (!result.ok) throw new Error('enrollment failed in setup');
  return result.session;
}

/** A runtime whose event store is a SwappableEventStore fed by a per-community store factory. */
function newSiloRuntime() {
  const secure = new InMemorySecureStorage();
  // One persistent InMemory store per community id, so switching back to A returns A's data.
  const stores = new Map<string, EventStore>();
  const makeStore = async (cid: string | null): Promise<EventStore> => {
    const key = cid ?? '__none__';
    let store = stores.get(key);
    if (!store) {
      store = new InMemoryEventStore();
      stores.set(key, store);
    }
    return store;
  };
  const store = new SwappableEventStore(new InMemoryEventStore());
  const runtime = new AppRuntime({
    secureStorage: secure,
    store,
    createStore: makeStore,
    hash: identityHash,
    autoLockMs: 60_000,
    publish: async () => ({accepted: true, message: 'ok'}),
  });
  return {runtime, stores};
}

describe('AppRuntime multi-community silo', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('joining a second community swaps npub + feed with a complete silo, and switching restores each', async () => {
    const {runtime} = newSiloRuntime();
    await runtime.init();

    // Join community A, unlock, post.
    await runtime.completeEnrollment(await makeSessionFor(RELAY_A), '1234', '9999');
    expect(await runtime.submitPin('1234')).toBe('unlocked');
    const npubA = runtime.getSnapshot().currentUserPubkey;
    expect(npubA).toBeTruthy();
    await runtime.post('from-A', ['a']);
    expect(runtime.getSnapshot().feed.items.map(i => i.content)).toContain('from-A');

    // Join community B (additive — a new identity slot + its own store). This switches to B.
    await runtime.completeEnrollment(await makeSessionFor(RELAY_B), '1234', '');
    expect(await runtime.submitPin('1234')).toBe('unlocked');
    const npubB = runtime.getSnapshot().currentUserPubkey;

    // Different community ⇒ different on-device identity.
    expect(npubB).toBeTruthy();
    expect(npubB).not.toBe(npubA);

    // SILO: B's feed does NOT contain A's post. Post into B.
    let contents = runtime.getSnapshot().feed.items.map(i => i.content);
    expect(contents).not.toContain('from-A');
    await runtime.post('from-B', ['b']);
    contents = runtime.getSnapshot().feed.items.map(i => i.content);
    expect(contents).toContain('from-B');
    expect(contents).not.toContain('from-A');

    // Switch back to A: npub + feed flip back, and B's post is gone from view.
    await runtime.switchCommunity(communityId(RELAY_A));
    expect(runtime.getSnapshot().currentUserPubkey).toBe(npubA);
    contents = runtime.getSnapshot().feed.items.map(i => i.content);
    expect(contents).toContain('from-A');
    expect(contents).not.toContain('from-B');

    // Switch to B again: its own post is back, A's is hidden.
    await runtime.switchCommunity(communityId(RELAY_B));
    expect(runtime.getSnapshot().currentUserPubkey).toBe(npubB);
    contents = runtime.getSnapshot().feed.items.map(i => i.content);
    expect(contents).toContain('from-B');
    expect(contents).not.toContain('from-A');

    runtime.dispose();
  });

  it('leaving a community wipes its slot and switches away', async () => {
    const {runtime} = newSiloRuntime();
    await runtime.init();
    await runtime.completeEnrollment(await makeSessionFor(RELAY_A), '1234', '9999');
    await runtime.submitPin('1234');
    await runtime.completeEnrollment(await makeSessionFor(RELAY_B), '1234', '');
    await runtime.submitPin('1234');

    // Two communities, two identity slots.
    expect((await runtime.getCommunities()).list).toHaveLength(2);
    expect((await runtime.listKeySlots()).slots).toHaveLength(2);

    // Leave B (the active one). Active flips to A; B's slot is wiped.
    await runtime.removeCommunity(communityId(RELAY_B));
    const {list, activeId} = await runtime.getCommunities();
    expect(list).toHaveLength(1);
    expect(list[0]!.id).toBe(communityId(RELAY_A));
    expect(activeId).toBe(communityId(RELAY_A));
    expect((await runtime.listKeySlots()).slots).toHaveLength(1);

    runtime.dispose();
  });
});
