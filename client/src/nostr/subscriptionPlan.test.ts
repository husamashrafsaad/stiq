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
import {SUBSCRIBED_KINDS} from '../contracts';
import {clearRecentLogs, getRecentLogs} from '../util/log';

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

describe('createFeedAndDmPlan — allowed-kinds lockstep (C6)', () => {
  beforeEach(() => clearRecentLogs());
  const capsWarns = () => getRecentLogs().filter(e => e.level === 'warn' && e.scope === 'caps');

  it('WARNS (never drops a sub) when a subscribed kind is missing from the relay allow-list', () => {
    const store = new InMemoryEventStore();
    const me = getPublicKey(generateSecretKey());
    // Advertise every subscribed kind EXCEPT the feed post kind → drift on kind 1.
    const allowed = SUBSCRIBED_KINDS.filter(k => k !== 1);
    const plan = createFeedAndDmPlan({store, getMyPubkey: () => me, getAllowedKinds: () => allowed});
    const subs = plan();
    expect(subs.find(s => s.subId === 'feed')).toBeDefined(); // subs unchanged — never rejected
    const w = capsWarns();
    expect(w).toHaveLength(1);
    expect(w[0]!.msg).toContain('feed-plan');
    expect(w[0]!.msg).toContain('1');
  });

  it('stays silent at caps fallback (allowedKinds ⊇ SUBSCRIBED_KINDS) and when no getter is wired', () => {
    const store = new InMemoryEventStore();
    const me = getPublicKey(generateSecretKey());
    // Fallback allow-list (client kind union) — superset of SUBSCRIBED_KINDS → no drift.
    createFeedAndDmPlan({store, getMyPubkey: () => me, getAllowedKinds: () => [...SUBSCRIBED_KINDS]})();
    createFeedAndDmPlan({store, getMyPubkey: () => me})(); // no getter at all
    expect(capsWarns()).toHaveLength(0);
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

  it('cover-mixes the npub-scoped subs (dm #p, self-lists authors, space-keys #p) with one shared decoy set', () => {
    const store = new InMemoryEventStore();
    const authors = Array.from({length: 6}, () => generateSecretKey());
    authors.forEach((sk, i) => store.save(postBy(sk, i + 1)));
    const me = getPublicKey(generateSecretKey());

    // No `sample` override → the production deterministic keyed selection is exercised.
    const subs = createFeedAndDmPlan({store, getMyPubkey: () => me, decoyCount: 4})();
    const dmP = subs.find(s => s.subId === 'dm')!.filter['#p']!;
    const listAuthors = subs.find(s => s.subId === 'self-lists')!.filter.authors!;
    const keyP = subs.find(s => s.subId === 'space-keys')!.filter['#p']!;

    expect(dmP).toContain(me); // the real npub is present…
    expect(dmP.length).toBe(5); // …but as one of me + 4 decoys, not alone
    // The SAME cover set backs all three subs, so intersecting them across each other (or the same
    // sub across reconnects) never isolates `me`.
    expect(new Set(listAuthors)).toEqual(new Set(dmP));
    expect(new Set(keyP)).toEqual(new Set(dmP));
    // Decoys are real, relay-plausible feed authors.
    const allowed = new Set([me, ...authors.map(getPublicKey)]);
    dmP.forEach(p => expect(allowed.has(p)).toBe(true));
  });

  it('keeps the decoy cover set STABLE across reconnects (defeats the intersection attack)', () => {
    const store = new InMemoryEventStore();
    Array.from({length: 6}, () => generateSecretKey()).forEach((sk, i) => store.save(postBy(sk, i + 1)));
    const me = getPublicKey(generateSecretKey());
    const plan = createFeedAndDmPlan({store, getMyPubkey: () => me, decoyCount: 4});

    const first = plan().find(s => s.subId === 'dm')!.filter['#p']!;
    const second = plan().find(s => s.subId === 'dm')!.filter['#p']!;
    const third = plan().find(s => s.subId === 'dm')!.filter['#p']!;
    // Identical set AND order across reconnects → the invariant is the whole set, not just `me`.
    expect(second).toEqual(first);
    expect(third).toEqual(first);
    expect(first.length).toBeGreaterThan(1);
  });

  it('freezes the decoy candidate pool so the cover set stays STABLE as the live pool grows (S6)', () => {
    const store = new InMemoryEventStore();
    const initialAuthors = Array.from({length: 6}, () => generateSecretKey());
    initialAuthors.forEach((sk, i) => store.save(postBy(sk, i + 1)));
    const initialPubkeys = new Set(initialAuthors.map(getPublicKey));
    const me = getPublicKey(generateSecretKey());

    // Isolated per-test frozen store (also exercises the persistence seam that survives restarts).
    const frozen = new Map<string, readonly string[]>();
    const frozenDecoyStore = {
      load: (k: string) => frozen.get(k),
      save: (k: string, d: readonly string[]) => {
        frozen.set(k, d);
      },
    };
    // No `sample` override → the production, drift-prone keyed ranking path is exercised.
    const plan = createFeedAndDmPlan({store, getMyPubkey: () => me, decoyCount: 4, frozenDecoyStore});

    const before = plan().find(s => s.subId === 'dm')!.filter['#p']!;
    expect(before).toContain(me);
    expect(before.length).toBe(5); // me + 4 decoys

    // The live feed-author pool grows by many new authors across reconnects — enough that, ranking
    // over the LIVE set, at least one would almost certainly out-rank a current decoy and drift it.
    Array.from({length: 30}, () => generateSecretKey()).forEach((sk, i) =>
      store.save(postBy(sk, 100 + i)),
    );

    const after = plan().find(s => s.subId === 'dm')!.filter['#p']!;
    // Identical set AND order despite the pool growing 6→36 — membership is frozen, not re-ranked.
    expect(after).toEqual(before);
    // Deterministic proof no newly-arrived author leaked into the cover set: every decoy is still one
    // of the ORIGINAL frozen candidates (a new author could only appear if the live pool were re-ranked).
    after.filter(p => p !== me).forEach(p => expect(initialPubkeys.has(p)).toBe(true));
  });

  it('too few members: omits self-lists and leaves dm/space-keys unscoped — never pins `me`', () => {
    const store = new InMemoryEventStore();
    const me = getPublicKey(generateSecretKey());
    const subs = createFeedAndDmPlan({store, getMyPubkey: () => me})();

    // No decoy pool to hide among: rather than leak `authors:[me]`, self-lists is dropped.
    expect(subs.find(s => s.subId === 'self-lists')).toBeUndefined();
    expect(subs.find(s => s.subId === 'dm')!.filter['#p']).toBeUndefined();
    const keys = subs.find(s => s.subId === 'space-keys')!;
    expect(keys.filter['#p']).toBeUndefined(); // unscoped firehose, never `#p:[me]`
    expect(keys.filter.kinds).toEqual([Kind.SpaceKeyDelivery]);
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
