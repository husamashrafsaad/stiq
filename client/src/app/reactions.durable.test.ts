/**
 * Reaction exhaustion is a visible failure + a clean revert, never a silent vanish (T4.3).
 *
 * Phase 0 explicitly left reactions (channel/group tap-reactions, DM emoji reactions) off the durable
 * PendingWrite queue by design — a reaction has no draft worth preserving, so there is no Retry to
 * wire (see PendingWrite's doc in AppRuntime.ts). But "no draft to keep" is not the same as "no
 * feedback at all": on a token drought the optimistic reaction must revert (never stick around as a
 * phantom, never silently burn a token with the tap just fading away) AND the caller must be able to
 * learn it failed, so the SAME calm Alert every other write's exhaustion gets (App.tsx's runWrite)
 * fires here too.
 *
 * Channel/group reactions already got this right via signOptimisticWrite (renderPlaceholder +
 * discardPlaceholder-on-catch + rethrow) — this suite pins that behaviour explicitly (the revert, not
 * just the rejection spaceReactions.test.ts already covers). reactToDM did NOT: its catch block
 * swallowed the error with no rethrow, so a failed DM reaction reverted with ZERO visible feedback —
 * runWrite's `.then(() => true, ...)` never even saw a rejection, unlike every other reaction. That is
 * the bug this suite's last describe block catches and fixes.
 */
jest.mock('../config', () => ({...jest.requireActual('../config'), TIMING_JITTER: false}));

import {AppRuntime} from './AppRuntime';
import {BlindTokensExhausted} from '../blind/blindSigner';
import {InMemorySecureStorage} from '../keys/keystore';
import {KeyRing} from '../keys/keyRing';
import {InMemoryEventStore, SwappableEventStore, type EventStore} from '../nostr/store';
import {Enrollment, type Session} from '../onboarding/enrollment';
import {MockBlindRsa} from '../onboarding/blindrsa';
import {communityId} from '../communities/communityStore';
import {makePoolWallet} from '../blind/tokenPool';
import {EpochWallet, walletKeyFingerprint} from '../blind/wallet';
import {newTokenKeypair} from '../blind/holderProof';
import {Purpose} from '../contracts';
import {Kind} from '../nostr/events';
import {generateSecretKey, getPublicKey} from 'nostr-tools/pure';
import type {Community} from '../onboarding/community';
import type {Event} from 'nostr-tools/pure';

const identityHash = async (d: Uint8Array) => d;
const RELAY = `ws://${'a'.repeat(56)}.onion`;
const CK = Buffer.from(new Uint8Array(32).fill(5)).toString('base64');
const ISSUER = 'aXNz';
const ISSUER_FP = walletKeyFingerprint(ISSUER);
const GID = 'g'.repeat(12);
const MSG_ID = 'e'.repeat(64);
const MSG_PK = 'f'.repeat(64);
// A real secp256k1 point — reactToDM's seal runs actual NIP-44 ECDH against it, so (unlike MSG_PK
// above, which is only ever used as an opaque tag value) a fabricated 'c'.repeat(64) is not valid.
const PEER = getPublicKey(generateSecretKey());
const RUMOR_ID = 'd'.repeat(64);

/** A blind-provisioned (v3) community — needed for the channel-reaction blind path (feedSigner). */
const v3 = (): Community => ({
  relayUrl: RELAY,
  issuerPublicKey: ISSUER,
  organizerPubkey: 'b'.repeat(64),
  communityKey: CK,
});

async function makeSession(): Promise<Session> {
  const {enrollment} = await Enrollment.begin(v3(), new MockBlindRsa(), 'STIQ-TEST-REACTDURABLE');
  const result = await enrollment.complete('stiq:cred-resp:1;AQIDBA==');
  if (!result.ok) throw new Error('enrollment failed in setup');
  return result.session;
}

function newRuntime(relayInfo: () => unknown) {
  const secure = new InMemorySecureStorage();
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
  const published: Event[] = [];
  const runtime = new AppRuntime({
    secureStorage: secure,
    store: new SwappableEventStore(new InMemoryEventStore()),
    createStore: makeStore,
    hash: identityHash,
    autoLockMs: 60_000,
    publish: async (e: Event) => {
      published.push(e);
      return {accepted: true, message: 'ok'};
    },
    fetchRelayInfo: async () => relayInfo(),
  });
  return {runtime, secure, published};
}

async function slotIdFor(secure: InMemorySecureStorage): Promise<string> {
  const ring = new KeyRing(secure);
  return (await ring.getActiveSlotId()) ?? communityId(RELAY);
}

/** Seed the active community's SPACE-WRITE wallet so a group reaction's bearer/pre-sign spend or a
 *  DM reaction's token attach can spend a space-write token. */
async function seedSpaceWallet(secure: InMemorySecureStorage, n = 5): Promise<void> {
  const wallet = makePoolWallet(Purpose.SpaceWrite, secure, await slotIdFor(secure), ISSUER_FP);
  await wallet.add(
    0,
    Array.from({length: n}, () => {
      const {q, Q} = newTokenKeypair();
      return {token: Q, sig: new Uint8Array(32), secret: q};
    }),
  );
}

async function enrolled(relayInfo: () => unknown) {
  const h = newRuntime(relayInfo);
  await h.runtime.init();
  await h.runtime.completeEnrollment(await makeSession(), '1234', '9999');
  expect(await h.runtime.submitPin('1234')).toBe('unlocked');
  await h.runtime.onRelayConnected(); // fetches + applies the mocked relay caps
  await flush();
  h.published.length = 0; // drop the kind-9011 binding-event publish from enrollment itself
  return h;
}

/** Drain the fire-and-forget promise chains the publish/draw path fans out into. */
async function flush(): Promise<void> {
  for (let i = 0; i < 40; i++) await Promise.resolve();
}

const capsDoc = (stiq: Record<string, unknown>) => ({'stiq-capabilities': stiq});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('channel reaction (blind path) — exhaustion reverts the optimistic tap, never vanishes silently', () => {
  it('reactToChannelMessage rejects AND removes the optimistic reaction from the store on posting-wallet exhaustion', async () => {
    const {runtime, published} = await enrolled(() => capsDoc({enforced: {blind_required: true}}));
    // No posting wallet seeded, no drawTokensNow wired — feedSigner's blind sign throws
    // BlindTokensExhausted straight from BlindSigner.sign() (no on-demand draw-and-retry available).

    await expect(runtime.reactToChannelMessage(MSG_ID, MSG_PK, '\u{1f525}')).rejects.toThrow(BlindTokensExhausted);
    await flush();

    expect(published).toHaveLength(0); // nothing ever reached the relay
    // Reverted, not left dangling: the reaction tally for this message is empty, exactly as if the
    // tap never happened — the placeholder never sticks around as a phantom reaction.
    expect(runtime.getReactionsByTarget().get(MSG_ID) ?? []).toHaveLength(0);
    // Reactions have no Retry to preserve (see the module doc) — nothing should linger 'failed'.
    expect([...runtime.getSnapshot().sendStatus.values()]).not.toContain('failed');
    runtime.dispose();
  });

  it('a successful channel reaction (tokens available) is NOT reverted and stays in the tally', async () => {
    const {runtime, secure, published} = await enrolled(() => capsDoc({enforced: {blind_required: true}}));
    const wallet = new EpochWallet(secure, await slotIdFor(secure), ISSUER_FP);
    await wallet.add(
      0,
      Array.from({length: 5}, () => {
        const {q, Q} = newTokenKeypair();
        return {token: Q, sig: new Uint8Array(32), secret: q};
      }),
    );

    await runtime.reactToChannelMessage(MSG_ID, MSG_PK, '\u{1f525}');
    await flush();

    expect(published.some(e => e.kind === Kind.Reaction)).toBe(true);
    expect(runtime.getReactionsByTarget().get(MSG_ID) ?? []).toHaveLength(1);
    runtime.dispose();
  });
});

describe('group reaction (bearer/space-token path) — exhaustion reverts the optimistic tap, never vanishes silently', () => {
  it('reactToGroupMessage rejects AND removes the optimistic reaction from the store once space tokens are required and the wallet is empty', async () => {
    const {runtime, published} = await enrolled(() =>
      capsDoc({enforced: {blind_required: true, space_tokens_required: true}}),
    );
    // No space wallet seeded — the pre-sign hook's spend throws BlindTokensExhausted (same setup as
    // spaceReactions.test.ts's "yields to the space-token chain" test; this suite adds the revert check).

    await expect(runtime.reactToGroupMessage(GID, MSG_ID, MSG_PK, '+')).rejects.toThrow(BlindTokensExhausted);
    await flush();

    expect(published).toHaveLength(0);
    expect(runtime.getReactionsByTarget().get(MSG_ID) ?? []).toHaveLength(0);
    expect([...runtime.getSnapshot().sendStatus.values()]).not.toContain('failed');
    runtime.dispose();
  });
});

describe('DM reaction — exhaustion reverts the optimistic reaction AND now surfaces the failure (T4.3 fix)', () => {
  it('reactToDM rejects (previously swallowed silently) and rolls back the optimistic myDmReactions entry', async () => {
    const {runtime, published} = await enrolled(() => capsDoc({enforced: {space_tokens_required: true}}));
    // No space wallet seeded — dmTokenAttach's spendSpaceTokens throws BlindTokensExhausted. Nothing
    // has mined yet at this point (attachTokens runs, and throws, BEFORE mineGiftWrap's PoW loop).

    await expect(runtime.reactToDM(PEER, RUMOR_ID, '❤️')).rejects.toThrow(BlindTokensExhausted);
    await flush();

    expect(published).toHaveLength(0); // no wrap ever reached the outbox/relay
    // The optimistic entry (pushed before the seal attempt) must be rolled back — never a phantom
    // reaction stuck with no explanation, and never silently absorbed with no signal to the caller.
    const priv = runtime as unknown as {myDmReactions: {targetRumorId: string; emoji: string}[]};
    expect(priv.myDmReactions).toHaveLength(0);
    runtime.dispose();
  });

  it('a successful DM reaction (tokens available) is NOT reverted and stays recorded', async () => {
    const {runtime, secure, published} = await enrolled(() =>
      // Low dm_pow so the real (cheap, non-mocked) PoW mine stays fast in-test — mirrors dm.test.ts's
      // own "low for a fast test" convention rather than stubbing the seal.
      capsDoc({enforced: {space_tokens_required: true}, dm_pow: 8}),
    );
    await seedSpaceWallet(secure);

    await runtime.reactToDM(PEER, RUMOR_ID, '❤️');
    await flush();

    expect(published.some(e => e.kind === Kind.GiftWrap)).toBe(true);
    const priv = runtime as unknown as {myDmReactions: {targetRumorId: string; emoji: string}[]};
    expect(priv.myDmReactions).toHaveLength(1);
    runtime.dispose();
  });
});
