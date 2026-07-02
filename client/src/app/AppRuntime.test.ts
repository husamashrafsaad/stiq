import {generateSecretKey, getPublicKey} from 'nostr-tools/pure';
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
