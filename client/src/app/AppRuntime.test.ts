import {finalizeEvent, generateSecretKey, getPublicKey} from 'nostr-tools/pure';
import {AppRuntime} from './AppRuntime';
import {InMemorySecureStorage} from '../keys/keystore';
import {InMemoryEventStore} from '../nostr/store';
import {Enrollment} from '../onboarding/enrollment';
import {MockBlindRsa} from '../onboarding/blindrsa';
import {sealDM} from '../dm/dm';
import {resolveScreen} from './route';
import type {Session} from '../onboarding/enrollment';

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
