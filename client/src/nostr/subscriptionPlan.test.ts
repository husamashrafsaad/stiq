import {finalizeEvent, generateSecretKey, getPublicKey, type Event} from 'nostr-tools/pure';
import {InMemoryEventStore} from './store';
import {Kind} from './events';
import {
  createFeedAndDmPlan,
  decoyPool,
  groupChatSince,
  highWaterSince,
  FEED_KINDS,
} from './subscriptionPlan';

function postBy(sk: Uint8Array, createdAt: number): Event {
  return finalizeEvent({kind: Kind.Post, created_at: createdAt, tags: [], content: 'x'}, sk);
}

/** A NIP-29 group chat message (kind 9) tagged with its group id via `#h`. */
function groupChat(groupId: string, createdAt: number, kind = 9): Event {
  const sk = generateSecretKey();
  return finalizeEvent({kind, created_at: createdAt, tags: [['h', groupId]], content: 'gm'}, sk);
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

describe('groupChatSince', () => {
  it('is undefined for a group we hold no chat for (fresh device gets full history)', () => {
    const store = new InMemoryEventStore();
    expect(groupChatSince(store, 'groupA', 300)).toBeUndefined();
    // Chat for a DIFFERENT group must not seed groupA's since.
    store.save(groupChat('groupB', 10_000));
    expect(groupChatSince(store, 'groupA', 300)).toBeUndefined();
  });

  it('is the group-scoped high-water mark minus overlap when warm', () => {
    const store = new InMemoryEventStore();
    store.save(groupChat('groupA', 9_000, 9));
    store.save(groupChat('groupA', 10_000, 11)); // thread root, newer
    store.save(groupChat('groupA', 9_500, 12)); // reply, older
    expect(groupChatSince(store, 'groupA', 300)).toBe(9_700);
  });

  it('is per-group: a quiet group does not inherit an active group newer HWM', () => {
    const store = new InMemoryEventStore();
    store.save(groupChat('quiet', 5_000));
    store.save(groupChat('active', 50_000));
    // `quiet` must resolve from its own newest message, not `active`'s.
    expect(groupChatSince(store, 'quiet', 300)).toBe(4_700);
    expect(groupChatSince(store, 'active', 300)).toBe(49_700);
  });
});

describe('FEED_KINDS', () => {
  // Guard the multi-user guarantee: every kind a member can publish as visible community content
  // must be on the feed REQ, or other users never receive it (the relay stores it, but no one
  // asks). Regression test for the firehose that only requested [1,7,1111,1984].
  it('requests posts, articles, polls, poll votes, voice, and channels — not just notes', () => {
    expect(FEED_KINDS).toEqual(
      expect.arrayContaining([
        Kind.Post,
        Kind.Reaction,
        Kind.Comment,
        Kind.Report,
        Kind.Article,
        Kind.Poll,
        Kind.PollResponse,
        1222, // voice note
        1244, // voice reply
        Kind.LiveChat,
        Kind.LiveActivity,
      ]),
    );
  });
});

describe('createFeedAndDmPlan', () => {
  it('org-config sub fetches enough kind-30078 to cover all addressable organizer docs', () => {
    const store = new InMemoryEventStore();
    const me = getPublicKey(generateSecretKey());
    const org = getPublicKey(generateSecretKey());
    const plan = createFeedAndDmPlan({store, getMyPubkey: () => me, getOrganizerPubkey: () => org});
    const cfg = plan().find(s => s.subId === 'org-config')!;
    expect(cfg).toBeDefined();
    expect(cfg.filter.authors).toEqual([org]);
    // Must be >1 so the moderator roster + limits + tag-policy all sync, not just the newest one.
    expect(cfg.filter.limit ?? 1).toBeGreaterThan(1);
  });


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

  it('enrolled but too few members: DM history stays private and is delivered in bounded pages', () => {
    const store = new InMemoryEventStore();
    const me = getPublicKey(generateSecretKey());
    const plan = createFeedAndDmPlan({store, getMyPubkey: () => me, decoyCount: 4});
    const dm = plan().find(s => s.subId === 'dm')!;
    expect(dm.filter.kinds).toEqual([Kind.GiftWrap]);
    expect(dm.filter['#p']).toBeUndefined();
    expect(dm.filter.limit).toBe(25);
    expect(dm.pagination).toEqual({pageSize: 25, delayMs: 50});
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

  it('caches the decoy pool across reconnects, re-scanning only when a new post arrives', () => {
    const store = new InMemoryEventStore();
    const authors = [generateSecretKey(), generateSecretKey(), generateSecretKey()];
    authors.forEach((sk, i) => store.save(postBy(sk, i + 1)));
    const me = getPublicKey(generateSecretKey());

    // Count kind-1 (Post) scans: decoyPool queries {kinds:[Kind.Post]}.
    const realQuery = store.query.bind(store);
    let postScans = 0;
    jest.spyOn(store, 'query').mockImplementation(q => {
      if (q.kinds?.length === 1 && q.kinds[0] === Kind.Post) postScans++;
      return realQuery(q);
    });

    const plan = createFeedAndDmPlan({store, getMyPubkey: () => me, decoyCount: 4, sample: takeFirst});

    plan(); // first connect — scans once, caches keyed on the kind-1 version
    plan(); // reconnect, no new post — must serve from cache (no re-scan)
    expect(postScans).toBe(1);

    store.save(postBy(generateSecretKey(), 100)); // a new post bumps the kind-1 version
    plan(); // reconnect — cache is now stale, re-scans exactly once
    expect(postScans).toBe(2);

    plan(); // and back to cached
    expect(postScans).toBe(2);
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
