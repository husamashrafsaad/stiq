/**
 * REPRO: "posting a tweet-like note with an inline picture or audio fails" (facts doc
 * INLINE_MEDIA_POST_FAILURE.md). This drives the REAL post() path — withMyName → publishPost →
 * feedSigner.sign (BlindSigner, community key loaded) → publishOptimistic → deliver — with the exact
 * content the composer hands over (a body carrying an inline `[[pic:…]]` / `[[voice:…]]` base64
 * token). Everything except the WebView editor runs here, so a logic-level failure would surface.
 */
// TIMING_JITTER (T15) ships default-ON but delays only the background wire send; these delivery-timing
// assertions run against a synchronous flush(), so disable the jitter here (jest.mock hoists above the
// imports). Every other config value keeps its real value via requireActual.
jest.mock('../config', () => ({...jest.requireActual('../config'), TIMING_JITTER: false}));

import {AppRuntime} from './AppRuntime';
import {InMemorySecureStorage} from '../keys/keystore';
import {KeyRing} from '../keys/keyRing';
import {InMemoryEventStore, SwappableEventStore, type EventStore} from '../nostr/store';
import {Enrollment, type Session} from '../onboarding/enrollment';
import {MockBlindRsa} from '../onboarding/blindrsa';
import {communityId} from '../communities/communityStore';
import {EpochWallet, walletKeyFingerprint} from '../blind/wallet';
import {newTokenKeypair} from '../blind/holderProof';
import type {Community} from '../onboarding/community';
import {type Event} from 'nostr-tools/pure';

const identityHash = async (d: Uint8Array) => d;
const RELAY_A = `ws://${'a'.repeat(56)}.onion`;
const CK_A = Buffer.from(new Uint8Array(32).fill(3)).toString('base64');
const ORG_PUB_A = 'a'.repeat(64);
const flush = (): Promise<void> => new Promise(r => setTimeout(r, 0));

async function makeSession(community: Community): Promise<Session> {
  const {enrollment} = await Enrollment.begin(community, new MockBlindRsa(), 'STIQ-TEST-0001');
  const result = await enrollment.complete('stiq:cred-resp:1;AQIDBA==');
  if (!result.ok) throw new Error('enrollment failed in setup');
  return result.session;
}

const v3 = (relayUrl: string, ck: string, org: string): Community => ({
  relayUrl,
  issuerPublicKey: 'aXNz',
  organizerPubkey: org,
  communityKey: ck,
});

/** base64 payload of ~`kb` KiB (valid alphabet, so extractInline* accepts it). */
function b64OfKiB(kb: number): string {
  return 'A'.repeat(kb * 1024);
}

function newRuntime() {
  const secure = new InMemorySecureStorage();
  const stores = new Map<string, EventStore>();
  const makeStore = async (cid: string | null): Promise<EventStore> => {
    const key = cid ?? '__none__';
    let s = stores.get(key);
    if (!s) { s = new InMemoryEventStore(); stores.set(key, s); }
    return s;
  };
  const published: Event[] = [];
  const runtime = new AppRuntime({
    secureStorage: secure,
    store: new SwappableEventStore(new InMemoryEventStore()),
    createStore: makeStore,
    hash: identityHash,
    autoLockMs: 60_000,
    publish: async (e: Event) => { published.push(e); return {accepted: true, message: 'ok'}; },
  });
  return {runtime, secure, published};
}

async function seedWallet(secure: InMemorySecureStorage, n = 5): Promise<void> {
  // The wallet is namespaced by the ACTIVE identity slot (per-account silo); this runs right after
  // enrollment, so the active slot is the one the runtime spends from.
  const ring = new KeyRing(secure);
  const slotId = (await ring.getActiveSlotId()) ?? communityId(RELAY_A);
  // Stamp the issuer-key fingerprint the runtime's key-siloed wallet expects (matches a real draw).
  const wallet = new EpochWallet(secure, slotId, walletKeyFingerprint('aXNz'));
  // Real holder-bound keypairs (P3): these tokens are spent + posted blind by the runtime.
  await wallet.add(
    0,
    Array.from({length: n}, () => {
      const {q, Q} = newTokenKeypair();
      return {token: Q, sig: new Uint8Array(32), secret: q};
    }),
  );
}

async function enrolledBlindRuntime() {
  const ctx = newRuntime();
  await ctx.runtime.init();
  await ctx.runtime.completeEnrollment(await makeSession(v3(RELAY_A, CK_A, ORG_PUB_A)), '1234', '9999');
  await ctx.runtime.submitPin('1234');
  await seedWallet(ctx.secure);
  ctx.published.length = 0;
  return ctx;
}

const isBlind = (e: Event): boolean => e.tags.some(t => t[0] === 'stiq_token' && !!t[1]);

describe('REPRO: inline-media note posting', () => {
  it('posts a PICTURE-only note blind, renders it optimistically, and delivers', async () => {
    const {runtime, published} = await enrolledBlindRuntime();
    const picToken = `[[pic:16;4;${b64OfKiB(60)}]]`;

    await runtime.post(picToken); // exactly what the composer's onSubmit passes
    await flush();

    const post = published.find(e => e.kind === 1);
    expect(post).toBeDefined();
    expect(isBlind(post!)).toBe(true);
    expect(post!.content).toContain('[[pic:16;4;'); // token survived intact
    expect(post!.content.length).toBeGreaterThan(60 * 1024);

    const snap = runtime.getSnapshot();
    const item = snap.feed.items.find(i => i.id === post!.id);
    expect(item).toBeDefined();                       // rendered optimistically
    // Confirmation is OK-driven (AppRuntime.deliver()) — no live-feed echo required.
    expect(snap.sendStatus.get(post!.id)).toBe('confirmed'); // delivered, not "failed"
    runtime.dispose();
  });

  it('posts a VOICE-only note (~270KB) blind, renders it, and delivers', async () => {
    const {runtime, published} = await enrolledBlindRuntime();
    const voiceToken = `[[voice:audio/mp4;30;${b64OfKiB(260)}]]`;

    await runtime.post(voiceToken);
    await flush();

    const post = published.find(e => e.kind === 1);
    expect(post).toBeDefined();
    expect(isBlind(post!)).toBe(true);
    expect(post!.content).toContain('[[voice:audio/mp4;30;');

    const snap = runtime.getSnapshot();
    expect(snap.feed.items.find(i => i.id === post!.id)).toBeDefined();
    expect(snap.feed.log.find(l => l.item.id === post!.id)).toBeUndefined(); // NOT auto-hidden to the log
    // Confirmation is OK-driven (AppRuntime.deliver()) — no live-feed echo required.
    expect(snap.sendStatus.get(post!.id)).toBe('confirmed'); // delivered, not "failed"
    runtime.dispose();
  });

  it('posts a MIXED prose+picture note blind and renders it', async () => {
    const {runtime, published} = await enrolledBlindRuntime();
    const body = `check out my pixel art ${`[[pic:16;4;${b64OfKiB(50)}]]`} nice right?`;

    await runtime.post(body, ['art']);
    await flush();

    const post = published.find(e => e.kind === 1);
    expect(post).toBeDefined();
    expect(isBlind(post!)).toBe(true);
    const snap = runtime.getSnapshot();
    expect(snap.feed.items.find(i => i.id === post!.id)).toBeDefined();
    // Confirmation is OK-driven (AppRuntime.deliver()) — no live-feed echo required.
    expect(snap.sendStatus.get(post!.id)).toBe('confirmed'); // delivered, not "failed"
    runtime.dispose();
  });
});
