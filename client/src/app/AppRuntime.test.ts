import {AppRuntime} from './AppRuntime';
import {InMemorySecureStorage} from '../keys/keystore';
import {InMemoryEventStore} from '../nostr/store';
import {Enrollment} from '../onboarding/enrollment';
import {MockBlindRsa} from '../onboarding/blindrsa';
import {resolveScreen} from './route';
import type {Session} from '../onboarding/enrollment';

const identityHash = async (d: Uint8Array) => d;
const community = {relayUrl: `ws://${'a'.repeat(56)}.onion`, issuerPublicKey: 'aXNz'};

async function makeSession(): Promise<Session> {
  const {enrollment} = await Enrollment.begin(community, new MockBlindRsa());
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

    // Finish onboarding (key on-device + credential) and set PINs.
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
