import {finalizeEvent, generateSecretKey, getPublicKey} from 'nostr-tools/pure';
import {nip19} from 'nostr-tools';
import {AppRuntime} from './AppRuntime';
import {InMemorySecureStorage} from '../keys/keystore';
import {InMemoryEventStore} from '../nostr/store';
import {Enrollment} from '../onboarding/enrollment';
import {MockBlindRsa} from '../onboarding/blindrsa';
import {sealDM} from '../dm/dm';
import {resolveScreen} from './route';
import type {Session} from '../onboarding/enrollment';
import {Kind} from '../nostr/events';
import {encodeGradient} from '../media/gradient';
import {decodeGradientHeader} from '../profile/displayName';
import {buildIdentityBeacon, encodeProfilePayload, D_IDENTITY_BEACON, D_IDENTITY_PROFILE} from '../profile/identityDoc';

const identityHash = async (d: Uint8Array) => d;
const community = {relayUrl: `ws://${'a'.repeat(56)}.onion`, issuerPublicKey: 'aXNz'};

async function makeSession(): Promise<Session> {
  const {enrollment} = await Enrollment.begin(community, new MockBlindRsa(), 'STIQ-TEST-0001');
  const result = await enrollment.complete('stiq:cred-resp:1;AQIDBA==');
  if (!result.ok) {
    throw new Error('enrollment failed in setup');
  }
  return result.session;
}

function newRuntime(secure = new InMemorySecureStorage()) {
  return new AppRuntime({
    secureStorage: secure,
    store: new InMemoryEventStore(),
    hash: identityHash,
    autoLockMs: 60_000,
    publish: async () => ({accepted: true, message: 'ok'}),
  });
}

describe('AppRuntime lifecycle', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('drives onboarding → enrolled+locked → unlocked feed → duress → onboarding', async () => {
    const runtime = newRuntime();
    await runtime.init();
    expect(resolveScreen(runtime.getSnapshot())).toBe('onboarding');

    // Finish onboarding: stores key + credential and enrolls in one step.
    await runtime.completeEnrollment(await makeSession(), '1234', '9999');
    expect(runtime.getSnapshot().enrolled).toBe(true);
    expect(resolveScreen(runtime.getSnapshot())).toBe('lock');

    // Standard PIN opens the feed.
    expect(await runtime.submitPin('1234')).toBe('unlocked');
    expect(resolveScreen(runtime.getSnapshot())).toBe('feed');

    // A composed post appears in the feed (signed on-device, published, cached).
    await runtime.post('hello world', ['news']);
    const snap = runtime.getSnapshot();
    expect(snap.feed.items.map(i => i.content)).toContain('hello world');
    expect(snap.feed.items[0]!.tags).toEqual(['news']);

    // Duress PIN wipes and returns to onboarding (key gone).
    expect(await runtime.submitPin('9999')).toBe('wiped');
    expect(runtime.getSnapshot().enrolled).toBe(false);
    expect(resolveScreen(runtime.getSnapshot())).toBe('onboarding');
    runtime.dispose();
  });

  it('changing my own gradient rebuilds the feed so my posts re-render with it', async () => {
    const runtime = newRuntime();
    await runtime.init();
    await runtime.completeEnrollment(await makeSession(), '1234', '9999');
    await runtime.submitPin('1234');

    await runtime.post('my idea', []);
    const before = runtime.getSnapshot();
    const mineBefore = before.feed.items.find(i => i.content === 'my idea');
    expect(mineBefore).toBeDefined();
    expect(mineBefore!.authorGradient).toBeUndefined(); // no gradient set yet → seed default

    // Changing the gradient writes NO Nostr event, so the feed-cache's version key doesn't move.
    // The identity-version counter is what forces buildFeed to re-run.
    const grad = {type: 'linear' as const, angle: 90, stops: ['#ff0000', '#00ff00']};
    await runtime.setMyGradient(grad);

    const after = runtime.getSnapshot();
    expect(after.feed).not.toBe(before.feed); // cache invalidated → fresh feed reference
    const mineAfter = after.feed.items.find(i => i.content === 'my idea');
    expect(mineAfter!.authorGradient).toEqual(grad);
    runtime.dispose();
  });

  it('announces identity via a relay-blind beacon + encrypted profile when the gradient changes', async () => {
    const store = new InMemoryEventStore();
    const runtime = new AppRuntime({
      secureStorage: new InMemorySecureStorage(),
      store,
      hash: identityHash,
      autoLockMs: 60_000,
      publish: async () => ({accepted: true, message: 'ok'}),
    });
    await runtime.init();
    await runtime.completeEnrollment(await makeSession(), '1234', '9999');
    await runtime.submitPin('1234');

    const grad = {type: 'linear' as const, angle: 90, stops: ['#ff0000', '#00ff00']};
    await runtime.setMyGradient(grad);

    const appData = store.query({kinds: [Kind.AppData]});
    const beacon = appData.find(e => e.tags.some(t => t[0] === 'd' && t[1] === D_IDENTITY_BEACON));
    const profile = appData.find(e => e.tags.some(t => t[0] === 'd' && t[1] === D_IDENTITY_PROFILE));

    // Beacon: relay-blind SOH header carrying the gradient (the relay never interprets it).
    expect(beacon).toBeDefined();
    expect(decodeGradientHeader(beacon!.content)).toBe(encodeGradient(grad));
    // Encrypted profile: NIP-44 ciphertext — the plaintext gradient is NOT visible to the relay.
    expect(profile).toBeDefined();
    expect(profile!.content).not.toContain('ff0000');
    expect(profile!.content).not.toBe(encodeProfilePayload('', encodeGradient(grad)));
    runtime.dispose();
  });

  it('learns a peer’s name + gradient from their identity beacon (no post required)', async () => {
    const store = new InMemoryEventStore();
    const runtime = new AppRuntime({
      secureStorage: new InMemorySecureStorage(),
      store,
      hash: identityHash,
      autoLockMs: 60_000,
      publish: async () => ({accepted: true, message: 'ok'}),
    });
    await runtime.init();
    await runtime.completeEnrollment(await makeSession(), '1234', '9999');
    await runtime.submitPin('1234');

    const peerSK = generateSecretKey();
    const peerPub = getPublicKey(peerSK);
    const peerGrad = {type: 'linear' as const, angle: 210, stops: ['#123456', '#abcdef']};
    const beacon = finalizeEvent(buildIdentityBeacon('Peer', encodeGradient(peerGrad), 3000)!, peerSK);
    store.save(beacon);
    runtime.handleIncomingEvent(beacon);

    const prof = runtime.getProfile(peerPub);
    expect(prof.name).toBe('Peer');
    // Compare via the wire form — that's exactly what propagates and is rendered.
    expect(encodeGradient(prof.gradient!)).toBe(encodeGradient(peerGrad));
    runtime.dispose();
  });

  it('adopts our own newer encrypted profile from another device, ignoring a stale one', async () => {
    const store = new InMemoryEventStore();
    const runtime = new AppRuntime({
      secureStorage: new InMemorySecureStorage(),
      store,
      hash: identityHash,
      autoLockMs: 60_000,
      publish: async () => ({accepted: true, message: 'ok'}),
    });
    await runtime.init();
    await runtime.completeEnrollment(await makeSession(), '1234', '9999');
    await runtime.submitPin('1234');

    expect(runtime.getMyDisplayName()).toBe('');
    expect(runtime.getMyGradient()).toBeNull();

    // "Device B" (same key) publishes a newer encrypted profile; we adopt it across devices.
    const identity = (runtime as unknown as {identity: {buildEncryptedProfile: (p: string, at: number) => Promise<import('nostr-tools/pure').Event>}}).identity;
    const adopt = (e: import('nostr-tools/pure').Event): Promise<void> =>
      (runtime as unknown as {adoptEncryptedProfile: (ev: import('nostr-tools/pure').Event) => Promise<void>}).adoptEncryptedProfile(e);

    const grad = {type: 'linear' as const, angle: 45, stops: ['#010203', '#040506']};
    const newer = await identity.buildEncryptedProfile(encodeProfilePayload('Roamer', encodeGradient(grad)), 5000);
    await adopt(newer);
    expect(runtime.getMyDisplayName()).toBe('Roamer');
    expect(runtime.getMyGradient()).toEqual(grad);

    // A stale copy (older created_at) must NOT clobber the fresher adopted identity.
    const stale = await identity.buildEncryptedProfile(encodeProfilePayload('Old', ''), 1);
    await adopt(stale);
    expect(runtime.getMyDisplayName()).toBe('Roamer');
    runtime.dispose();
  });

  it('resolves to onboarding when no secure storage is available', async () => {
    const runtime = new AppRuntime({secureStorage: null, store: new InMemoryEventStore()});
    await runtime.init();
    expect(resolveScreen(runtime.getSnapshot())).toBe('onboarding');
    expect(await runtime.submitPin('1234')).toBe('rejected');
    runtime.dispose();
  });

  it('decrypts a received DM into the inbox and the duress wipe clears it', async () => {
    const store = new InMemoryEventStore();
    const runtime = new AppRuntime({
      secureStorage: new InMemorySecureStorage(),
      store,
      hash: identityHash,
      autoLockMs: 60_000,
      publish: async () => ({accepted: true, message: 'ok'}),
    });
    const session = await makeSession();
    await runtime.completeEnrollment(session, '1234', '9999');
    await runtime.submitPin('1234');

    // Someone seals a DM to our pubkey; it lands in our cache.
    const senderSK = generateSecretKey();
    store.save(sealDM(senderSK, session.pubkey, 'hello there'));
    await runtime.refreshInbox();

    const inbox = runtime.getSnapshot().inbox;
    expect(inbox).toHaveLength(1);
    expect(inbox[0]!.messages[0]!.text).toBe('hello there');
    expect(inbox[0]!.peer).toBe(getPublicKey(senderSK));

    // Duress wipes the gift wraps with the cache.
    await runtime.submitPin('9999');
    expect(runtime.getSnapshot().inbox).toEqual([]);
    expect(store.size()).toBe(0);
    runtime.dispose();
  });

  it('notifies subscribers with snapshots', async () => {
    const runtime = newRuntime();
    const seen: boolean[] = [];
    runtime.subscribe(s => seen.push(s.enrolled));
    await runtime.init();
    await runtime.completeEnrollment(await makeSession(), '1234', '9999');
    expect(seen).toContain(true);
    runtime.dispose();
  });
});

describe('AppRuntime.getAuthorEventIds (log-batch source for the moderator console)', () => {
  const kindPost = 1;
  const kindArticle = 30023;

  it("returns only the target author's feed-post ids across post kinds", () => {
    const store = new InMemoryEventStore();
    const skA = generateSecretKey();
    const skB = generateSecretKey();
    const pkA = getPublicKey(skA);

    const p1 = finalizeEvent({kind: kindPost, created_at: 10, tags: [], content: 'a-post-1'}, skA);
    const p2 = finalizeEvent({kind: kindPost, created_at: 20, tags: [], content: 'a-post-2'}, skA);
    const art = finalizeEvent(
      {kind: kindArticle, created_at: 30, tags: [['d', 'x']], content: 'a-article'},
      skA,
    );
    const other = finalizeEvent({kind: kindPost, created_at: 40, tags: [], content: 'b-post'}, skB);
    [p1, p2, art, other].forEach(e => store.save(e));

    const runtime = new AppRuntime({secureStorage: new InMemorySecureStorage(), store});
    const ids = runtime.getAuthorEventIds(pkA);

    expect(ids).toContain(p1.id);
    expect(ids).toContain(p2.id);
    expect(ids).toContain(art.id);
    expect(ids).not.toContain(other.id);
    runtime.dispose();
  });
});

// ── Version-keyed derived-value caches in getSnapshot (findings #10/#11/#12/#13) ──────────────────
describe('AppRuntime getSnapshot() version-keyed derived caches', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  // An organizer whose signed 30078/1984 events are honoured (the organizer is always a moderator).
  const orgSK = generateSecretKey();
  const orgHex = getPublicKey(orgSK);
  const orgNpub = nip19.npubEncode(orgHex);

  async function enrolledRuntime(store: InMemoryEventStore) {
    const runtime = new AppRuntime({
      secureStorage: new InMemorySecureStorage(),
      store,
      hash: identityHash,
      autoLockMs: 60_000,
      organizerNpub: orgNpub,
      publish: async () => ({accepted: true, message: 'ok'}),
    });
    await runtime.init();
    await runtime.completeEnrollment(await makeSession(), '1234', '9999');
    await runtime.submitPin('1234');
    return runtime;
  }

  /** Organizer-signed kind-1984 stiq-action on an event id (lock/pin/hide/…). */
  const modAction = (targetId: string, action: string, at: number) =>
    finalizeEvent({kind: Kind.Report, created_at: at, tags: [['e', targetId], ['stiq-action', action]], content: ''}, orgSK);
  /** Organizer-signed kind-1984 ban on an author pubkey. */
  const banAction = (authorHex: string, at: number) =>
    finalizeEvent({kind: Kind.Report, created_at: at, tags: [['p', authorHex], ['stiq-action', 'ban']], content: 'banned'}, orgSK);
  /** Organizer-signed kind-30078 limits doc. */
  const limitsDoc = (allowVoice: boolean, at: number) =>
    finalizeEvent({kind: Kind.AppData, created_at: at, tags: [['d', 'stiq:limits']], content: JSON.stringify({allow_voice: allowVoice})}, orgSK);

  it('a cache-hit snapshot (no intervening save) issues ZERO store.query calls', async () => {
    const store = new InMemoryEventStore();
    const runtime = await enrolledRuntime(store);
    runtime.getSnapshot(); // warm every version-keyed cache (roster, overlay, banned, limits, perms,
    // bookmarks, subscriptions, feed, channels, groups)
    const spy = jest.spyOn(store, 'query');
    runtime.getSnapshot();
    expect(spy).not.toHaveBeenCalled(); // all derived values served from cache — no bucket scans
    spy.mockRestore();
    runtime.dispose();
  });

  it('a new kind-1984 lock report invalidates the moderation overlay on the next snapshot', async () => {
    const store = new InMemoryEventStore();
    const runtime = await enrolledRuntime(store);
    const before = runtime.getSnapshot();
    expect(before.lockedPostIds).not.toContain('post-1');

    store.save(modAction('post-1', 'lock', 1000)); // organizer locks a post
    const after = runtime.getSnapshot();
    expect(after.lockedPostIds).toContain('post-1'); // overlay recomputed → lock visible
    expect(after.lockedPostIds).not.toBe(before.lockedPostIds); // fresh array identity on real change
    runtime.dispose();
  });

  it('a new kind-1984 ban invalidates the banned-author set (feed rebuilds)', async () => {
    const store = new InMemoryEventStore();
    const runtime = await enrolledRuntime(store);
    const bannedSK = generateSecretKey();
    const bannedHex = getPublicKey(bannedSK);
    // A visible post by the soon-to-be-banned author.
    store.save(finalizeEvent({kind: Kind.Post, created_at: 900, tags: [], content: 'from-banned'}, bannedSK));
    const before = runtime.getSnapshot();
    expect(before.feed.items.some(i => i.content === 'from-banned')).toBe(true);

    store.save(banAction(bannedHex, 1000)); // organizer bans the author
    const after = runtime.getSnapshot();
    expect(after.feed.items.some(i => i.content === 'from-banned')).toBe(false); // banned → dropped
    runtime.dispose();
  });

  it('a new kind-30078 limits doc invalidates the cached limits (allowVoice flips)', async () => {
    const store = new InMemoryEventStore();
    const runtime = await enrolledRuntime(store);
    expect(runtime.getSnapshot().allowVoice).toBe(false); // no limits doc yet

    store.save(limitsDoc(true, 1000)); // organizer enables voice
    expect(runtime.getSnapshot().allowVoice).toBe(true); // cache invalidated by the 30078 version bump
    runtime.dispose();
  });

  it('a new kind-30078 roster invalidates the moderator roster (isModerator reflects it)', async () => {
    const store = new InMemoryEventStore();
    const runtime = await enrolledRuntime(store);
    const me = runtime.getSnapshot().currentUserPubkey!;
    expect(runtime.getSnapshot().isModerator).toBe(false); // not on any roster yet

    // Organizer publishes a roster that names me as a moderator.
    store.save(
      finalizeEvent(
        {kind: Kind.AppData, created_at: 1000, tags: [['d', 'stiq:moderators'], ['p', me]], content: ''},
        orgSK,
      ),
    );
    expect(runtime.getSnapshot().isModerator).toBe(true); // roster cache invalidated
    runtime.dispose();
  });

  it('bookmarkedPostIds / lockedPostIds keep a STABLE array identity when nothing relevant changes', async () => {
    const store = new InMemoryEventStore();
    const runtime = await enrolledRuntime(store);
    const a = runtime.getSnapshot();
    const b = runtime.getSnapshot();
    expect(b.bookmarkedPostIds).toBe(a.bookmarkedPostIds); // same reference — memo deps stop churning
    expect(b.lockedPostIds).toBe(a.lockedPostIds);
    expect(b.pinnedPostIds).toBe(a.pinnedPostIds);
    expect(b.subscribedChannelIds).toBe(a.subscribedChannelIds);
    runtime.dispose();
  });

  it('bookmarkedPostIds array identity CHANGES when a bookmark lands', async () => {
    const store = new InMemoryEventStore();
    const runtime = await enrolledRuntime(store);
    store.save(finalizeEvent({kind: Kind.Post, created_at: 900, tags: [], content: 'savable'}, generateSecretKey()));
    const before = runtime.getSnapshot();
    const postId = before.feed.items.find(i => i.content === 'savable')!.id;

    await runtime.toggleBookmark(postId);
    const after = runtime.getSnapshot();
    expect(after.bookmarkedPostIds).not.toBe(before.bookmarkedPostIds); // fresh identity on real change
    expect(after.bookmarkedPostIds).toContain(postId);
    runtime.dispose();
  });

  it('getEventScore serves from a version-cached reaction tally and invalidates on a new reaction', async () => {
    const store = new InMemoryEventStore();
    const runtime = await enrolledRuntime(store);
    const voterSK = generateSecretKey();
    const upvote = (at: number) =>
      finalizeEvent({kind: Kind.Reaction, created_at: at, tags: [['e', 'target-x']], content: '+'}, voterSK);

    store.save(upvote(1000));
    runtime.getEventScore('target-x'); // warm the tally
    const spy = jest.spyOn(store, 'query');
    // Two more score reads without a new reaction: served from the cached map, no re-scan.
    expect(runtime.getEventScore('target-x').score).toBe(1);
    expect(runtime.getEventScore('target-x').score).toBe(1);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();

    // A second reaction (different signer) bumps the kind-7 version → tally rebuilds.
    store.save(finalizeEvent({kind: Kind.Reaction, created_at: 1001, tags: [['e', 'target-x']], content: '+'}, generateSecretKey()));
    expect(runtime.getEventScore('target-x').score).toBe(2);
    runtime.dispose();
  });
});
