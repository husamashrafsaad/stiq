/**
 * Optimistic-design guarantee: a composed post is cached and rendered BEFORE the relay
 * acknowledges it (the UI never blocks on Tor). Its outbox status flips sending → accepted
 * once the relay returns OK, and clears once the event is echoed back (markEchoed).
 */
import {AppRuntime} from './AppRuntime';
import {InMemorySecureStorage} from '../keys/keystore';
import {InMemoryEventStore} from '../nostr/store';
import {Enrollment} from '../onboarding/enrollment';
import {MockBlindRsa} from '../onboarding/blindrsa';
import type {Session} from '../onboarding/enrollment';

const identityHash = async (d: Uint8Array) => d;
const community = {relayUrl: `ws://${'a'.repeat(56)}.onion`, issuerPublicKey: 'aXNz'};
const flush = (): Promise<void> => new Promise(r => setTimeout(r, 0));

async function makeSession(): Promise<Session> {
  const {enrollment} = await Enrollment.begin(community, new MockBlindRsa(), 'STIQ-TEST-0001');
  const result = await enrollment.complete('stiq:cred-resp:1;AQIDBA==');
  if (!result.ok) {
    throw new Error('enrollment failed in setup');
  }
  return result.session;
}

describe('optimistic writes', () => {
  it('caches and renders a post before the relay acknowledges, then marks it sent', async () => {
    // Gate only the POST publish; enrollment's binding publish must resolve normally.
    const gatedAcks: Array<(v: {accepted: boolean; message: string}) => void> = [];
    let gatePost = false;
    const runtime = new AppRuntime({
      secureStorage: new InMemorySecureStorage(),
      store: new InMemoryEventStore(),
      hash: identityHash,
      autoLockMs: 60_000,
      publish: () =>
        gatePost
          ? new Promise(res => gatedAcks.push(res))
          : Promise.resolve({accepted: true, message: 'ok'}),
    });
    await runtime.init();
    await runtime.completeEnrollment(await makeSession(), '1234', '9999');
    await runtime.submitPin('1234');
    gatePost = true;

    // Compose a post. The relay publish is still pending (gate unresolved)...
    await runtime.post('hello world', ['news']);

    // ...yet the post is already in the feed (optimistic) and marked "sending".
    const optimistic = runtime.getSnapshot();
    const item = optimistic.feed.items.find(i => i.content === 'hello world');
    expect(item).toBeDefined();
    expect(optimistic.sendStatus.get(item!.id)).toBe('sending');

    // Relay accepts (OK) → status advances to "accepted" but is kept until the echo.
    gatedAcks.forEach(ack => ack({accepted: true, message: 'ok'}));
    await flush();
    expect(runtime.getSnapshot().sendStatus.get(item!.id)).toBe('accepted');

    // The relay echoes the event back to us → delivered, then the marker clears.
    runtime.markEchoed(item!.id);
    expect(runtime.getSnapshot().sendStatus.get(item!.id)).toBe('confirmed');

    runtime.dispose();
  });

  it('keeps a post visible and marks it failed when the relay rejects', async () => {
    const runtime = new AppRuntime({
      secureStorage: new InMemorySecureStorage(),
      store: new InMemoryEventStore(),
      hash: identityHash,
      autoLockMs: 60_000,
      // Relay reachable, but it says no (a policy block): a genuine, retryable failure.
      publish: async () => ({accepted: false, message: 'blocked: rejected'}),
    });
    await runtime.init();
    await runtime.completeEnrollment(await makeSession(), '1234', '9999');
    await runtime.submitPin('1234');

    await runtime.post('rejected post', []);
    await flush();

    const snap = runtime.getSnapshot();
    const item = snap.feed.items.find(i => i.content === 'rejected post');
    expect(item).toBeDefined(); // still shown
    expect(snap.sendStatus.get(item!.id)).toBe('failed'); // retryable

    runtime.dispose();
  });

  it('keeps a post composed while the relay is offline QUEUED (not failed), then delivers on reconnect', async () => {
    // A post made before the onion circuit is up must NOT flash "failed": it isn't sent or
    // rejected, just waiting for a relay. It stays "sending" and auto-delivers on reconnect.
    let online = false;
    const runtime = new AppRuntime({
      secureStorage: new InMemorySecureStorage(),
      store: new InMemoryEventStore(),
      hash: identityHash,
      autoLockMs: 60_000,
      publish: async () =>
        online
          ? {accepted: true, message: 'ok'}
          : {accepted: false, message: 'relay not connected', offline: true},
    });
    await runtime.init();
    await runtime.completeEnrollment(await makeSession(), '1234', '9999');
    await runtime.submitPin('1234');

    // Relay still offline: compose a post.
    await runtime.post('queued while connecting', []);
    await flush();

    let snap = runtime.getSnapshot();
    const item = snap.feed.items.find(i => i.content === 'queued while connecting');
    expect(item).toBeDefined(); // shown immediately (optimistic)
    expect(snap.sendStatus.get(item!.id)).toBe('sending'); // QUEUED, not 'failed'

    // Relay comes up → onRelayConnected re-delivers the queued post → accepted.
    online = true;
    await runtime.onRelayConnected();
    await flush();
    snap = runtime.getSnapshot();
    expect(snap.sendStatus.get(item!.id)).toBe('accepted');

    // The relay echoes it back → confirmed.
    runtime.markEchoed(item!.id);
    expect(runtime.getSnapshot().sendStatus.get(item!.id)).toBe('confirmed');

    runtime.dispose();
  });
});
