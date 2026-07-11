/**
 * DM send resilience: a direct message routes its gift wrap through the SAME outbox as an
 * optimistic post, so a DM composed before the relay is up stays QUEUED (·, 'sending') and
 * auto-resends on reconnect — instead of the old fire-once publish that flashed 'failed' (✕)
 * the instant Tor wasn't ready (a DM the user could never retry — the thread has no Retry button).
 */
// TIMING_JITTER (T15) ships default-ON but delays only the background wire send; these delivery-timing
// assertions run against a synchronous flush(), so disable the jitter here (jest.mock hoists above the
// imports). Every other config value keeps its real value via requireActual.
jest.mock('../config', () => ({...jest.requireActual('../config'), TIMING_JITTER: false}));

import {finalizeEvent, generateSecretKey, getPublicKey, type Event} from 'nostr-tools/pure';
import {AppRuntime} from './AppRuntime';
import {InMemorySecureStorage} from '../keys/keystore';
import {InMemoryEventStore} from '../nostr/store';
import {Enrollment} from '../onboarding/enrollment';
import {MockBlindRsa} from '../onboarding/blindrsa';
import {Kind} from '../nostr/events';
import type {AppRuntimeDeps} from './AppRuntime';
import type {Session} from '../onboarding/enrollment';
import type {SecureStorage} from '../keys/keystore';
import type {EventStore} from '../nostr/store';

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

/**
 * Replace the real (NIP-13 difficulty-20, ~1M-hash) DM mine with a fast, well-formed gift wrap.
 * The fix under test is the outbox routing in sendDM/deliver, not the PoW itself, so a finalized
 * kind-1059 event with a unique id is all the outbox + store + publish path need.
 */
function stubSeal(runtime: AppRuntime): void {
  const rt = runtime as unknown as {
    identity: {sealDM: (pk: string, text: string, replyTo?: string) => Promise<{wrap: Event; rumorId: string}>};
  };
  rt.identity.sealDM = async (peerPk: string, text: string) => ({
    wrap: finalizeEvent(
      {kind: Kind.GiftWrap, created_at: Math.floor(Date.now() / 1000), tags: [['p', peerPk]], content: text},
      generateSecretKey(),
    ),
    rumorId: 'r'.repeat(64),
  });
}

/** The delivery status of our own sent DM with the given text, as the UI would read it. */
function sentStatus(runtime: AppRuntime, text: string): string | undefined {
  for (const c of runtime.getSnapshot().inbox) {
    const m = c.messages.find(msg => msg.text === text);
    if (m) return m.status;
  }
  return undefined;
}

function makeRuntime(
  secure: SecureStorage,
  store: EventStore,
  publish: AppRuntimeDeps['publish'],
): AppRuntime {
  return new AppRuntime({secureStorage: secure, store, hash: identityHash, autoLockMs: 60_000, publish});
}

describe('DM send path (offline queue + retry)', () => {
  it('keeps a DM composed while the relay is offline QUEUED (·), then delivers (✓) on reconnect', async () => {
    let online = false;
    const runtime = makeRuntime(new InMemorySecureStorage(), new InMemoryEventStore(), async () =>
      online
        ? {accepted: true, message: 'ok'}
        : {accepted: false, message: 'relay not connected', offline: true},
    );
    await runtime.init();
    await runtime.completeEnrollment(await makeSession(), '1234', '9999');
    await runtime.submitPin('1234');
    stubSeal(runtime);
    const peerPk = getPublicKey(generateSecretKey());

    // Relay still offline: the DM must NOT flash 'failed' — it's queued, not rejected.
    await runtime.sendDM(peerPk, 'hi while connecting');
    await flush();
    expect(sentStatus(runtime, 'hi while connecting')).toBe('sending');

    // Relay comes up → onRelayConnected re-delivers the queued wrap → 'sent'.
    online = true;
    await runtime.onRelayConnected();
    await flush();
    expect(sentStatus(runtime, 'hi while connecting')).toBe('sent');
    runtime.dispose();
  });

  it('marks a DM the relay genuinely rejects as failed (✕)', async () => {
    const runtime = makeRuntime(new InMemorySecureStorage(), new InMemoryEventStore(), async () => ({
      accepted: false,
      message: 'blocked: rejected',
    }));
    await runtime.init();
    await runtime.completeEnrollment(await makeSession(), '1234', '9999');
    await runtime.submitPin('1234');
    stubSeal(runtime);
    const peerPk = getPublicKey(generateSecretKey());

    await runtime.sendDM(peerPk, 'rejected dm');
    await flush();
    expect(sentStatus(runtime, 'rejected dm')).toBe('failed');
    runtime.dispose();
  });

  it('a DM queued offline survives a restart still QUEUED (not downgraded to failed) and delivers on reconnect', async () => {
    const secure = new InMemorySecureStorage();
    const peerPk = getPublicKey(generateSecretKey());

    // Session 1: enroll, then send a DM while the relay is offline (queued in the outbox).
    const rt1 = makeRuntime(secure, new InMemoryEventStore(), async () => ({
      accepted: false,
      message: 'relay not connected',
      offline: true,
    }));
    await rt1.init();
    await rt1.completeEnrollment(await makeSession(), '1234', '9999');
    await rt1.submitPin('1234');
    stubSeal(rt1);
    await rt1.sendDM(peerPk, 'queued across restart');
    await flush();
    expect(sentStatus(rt1, 'queued across restart')).toBe('sending');
    rt1.dispose();

    // Session 2: a fresh runtime over the SAME secure storage (reloads the outbox + sent echoes).
    // The persisted 'sending' echo must stay 'sending' — its wrap is still queued — NOT 'failed'.
    let online = false;
    const rt2 = makeRuntime(secure, new InMemoryEventStore(), async () =>
      online
        ? {accepted: true, message: 'ok'}
        : {accepted: false, message: 'relay not connected', offline: true},
    );
    await rt2.init();
    await rt2.submitPin('1234');
    expect(sentStatus(rt2, 'queued across restart')).toBe('sending');

    // And it auto-delivers once the relay is reachable.
    online = true;
    await rt2.onRelayConnected();
    await flush();
    expect(sentStatus(rt2, 'queued across restart')).toBe('sent');
    rt2.dispose();
  });
});
