import {finalizeEvent, generateSecretKey, getPublicKey, type Event} from 'nostr-tools/pure';
import {InMemoryEventStore} from './store';
import {Kind} from './events';
import {
  createFeedAndDmPlan,
  decoyPool,
  highWaterSince,
  FEED_KINDS,
} from './subscriptionPlan';

function postBy(sk: Uint8Array, createdAt: number): Event {
  return finalizeEvent({kind: Kind.Post, created_at: createdAt, tags: [], content: 'x'}, sk);
}

function giftWrap(createdAt: number): Event {
  const sk = generateSecretKey();
  return finalizeEvent({kind: Kind.GiftWrap, created_at: createdAt, tags: [], content: 'w'}, sk);
}

/** Deterministic sampler: take the first n elements (preserves order for assertions). */
const takeFirst = <T,>(arr: readonly T[], n: number): T[] => arr.slice(0, n);

describe('highWaterSince', () => {
  it('is undefined for a cold cache and high-water minus overlap when warm', () => {
    const store = new InMemoryEventStore();
    expect(highWaterSince(store, [Kind.Post], 300)).toBeUndefined();
    store.save(postBy(generateSecretKey(), 10_000));
    expect(highWaterSince(store, [Kind.Post], 300)).toBe(9_700);
  });
});

describe('decoyPool', () => {
  it('returns distinct feed authors excluding the user', () => {
    const store = new InMemoryEventStore();
    const a = generateSecretKey();
    const b = generateSecretKey();
    const me = generateSecretKey();
    store.save(postBy(a, 1));
    store.save(postBy(a, 2)); // same author twice -> distinct
    store.save(postBy(b, 3));
    store.save(postBy(me, 4));
    const pool = decoyPool(store, getPublicKey(me));
    expect(pool.sort()).toEqual([getPublicKey(a), getPublicKey(b)].sort());
  });
});

describe('createFeedAndDmPlan', () => {
  it('cold cache: bounds the feed with limit and emits no DM sub when locked', () => {
    const store = new InMemoryEventStore();
    const plan = createFeedAndDmPlan({store, getMyPubkey: () => undefined, feedLimit: 500});
    const subs = plan();
    expect(subs).toEqual([{subId: 'feed', filter: {kinds: FEED_KINDS, limit: 500}}]);
  });

  it('warm cache: feed sub uses incremental since', () => {
    const store = new InMemoryEventStore();
    store.save(postBy(generateSecretKey(), 10_000));
    const plan = createFeedAndDmPlan({store, getMyPubkey: () => undefined, overlapSeconds: 300});
    const feed = plan().find(s => s.subId === 'feed')!;
    expect(feed.filter).toEqual({kinds: FEED_KINDS, since: 9_700});
  });

  it('enrolled but too few members: DM sub is an unscoped firehose (no #p)', () => {
    const store = new InMemoryEventStore();
    const me = getPublicKey(generateSecretKey());
    const plan = createFeedAndDmPlan({store, getMyPubkey: () => me, decoyCount: 4});
    const dm = plan().find(s => s.subId === 'dm')!;
    expect(dm.filter.kinds).toEqual([Kind.GiftWrap]);
    expect(dm.filter['#p']).toBeUndefined();
  });

  it('enrolled with enough members: DM sub mixes the user with real decoys', () => {
    const store = new InMemoryEventStore();
    const authors = [generateSecretKey(), generateSecretKey(), generateSecretKey(), generateSecretKey()];
    authors.forEach((sk, i) => store.save(postBy(sk, i + 1)));
    const me = getPublicKey(generateSecretKey());
    const allowed = new Set([me, ...authors.map(getPublicKey)]);

    const plan = createFeedAndDmPlan({
      store,
      getMyPubkey: () => me,
      decoyCount: 4,
      sample: takeFirst,
    });
    const dm = plan().find(s => s.subId === 'dm')!;
    const ps = dm.filter['#p']!;
    expect(ps).toContain(me);
    expect(ps.length).toBeGreaterThanOrEqual(2);
    ps.forEach(p => expect(allowed.has(p)).toBe(true));
  });

  it('DM since reaches back past the NIP-17 timestamp-fuzz window', () => {
    const store = new InMemoryEventStore();
    const now = 1_000_000;
    store.save(giftWrap(now));
    const me = getPublicKey(generateSecretKey());
    const plan = createFeedAndDmPlan({store, getMyPubkey: () => me, overlapSeconds: 300});
    const dm = plan().find(s => s.subId === 'dm')!;
    // since = now - (overlap 300 + 2 days). Must be well below `now`.
    expect(dm.filter.since).toBe(now - (300 + 2 * 24 * 60 * 60));
  });
});
