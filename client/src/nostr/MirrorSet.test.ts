import {finalizeEvent, generateSecretKey, type Event} from 'nostr-tools/pure';
import {MirrorSet, fullHorizonNegentropy, type MirrorSpec} from './MirrorSet';
import {InMemoryEventStore, type EventStore} from './store';
import {FakeRelaySocket} from './socket.fake';
import type {RelaySocket} from './socket';
import type {NegentropySyncOptions} from './RelayClient';
import type {ReqFilter} from './protocol';
import {FEED_KINDS} from '../contracts';

/** A primary-shaped negentropy option: incremental `since` window, getItems reads FEED_KINDS from the
 *  shared store — the exact shape App.tsx builds. Used to prove secondaries widen it to full horizon. */
function primaryNegentropy(store: EventStore, filter: () => ReqFilter): NegentropySyncOptions {
  return {
    subId: 'feed',
    filter,
    getItems: f => {
      let evs = store.query({kinds: FEED_KINDS});
      if (f.since !== undefined) evs = evs.filter(e => e.created_at >= f.since!);
      if (f.limit !== undefined) evs = evs.slice(0, f.limit);
      return evs.map(e => ({id: e.id, timestamp: e.created_at}));
    },
    fallbackFilter: filter,
  };
}

function makePost(content: string, createdAt: number): Event {
  const sk = generateSecretKey();
  return finalizeEvent({kind: 1, created_at: createdAt, tags: [], content}, sk);
}

/** Tracks every socket the MirrorSet asks for by url, keyed so tests can drive a specific mirror. */
function trackedCreateSocket(): {
  createSocket: (url: string) => RelaySocket;
  socketsFor: (url: string) => FakeRelaySocket[];
  callCount: (url: string) => number;
} {
  const byUrl = new Map<string, FakeRelaySocket[]>();
  return {
    createSocket: (url: string) => {
      const socket = new FakeRelaySocket();
      const list = byUrl.get(url) ?? [];
      list.push(socket);
      byUrl.set(url, list);
      return socket;
    },
    socketsFor: (url: string) => byUrl.get(url) ?? [],
    callCount: (url: string) => (byUrl.get(url) ?? []).length,
  };
}

describe('MirrorSet', () => {
  it('is byte-identical to a bare RelayClient with zero secondary mirrors', async () => {
    const primarySocket = new FakeRelaySocket();
    const store = new InMemoryEventStore();
    const {createSocket, callCount} = trackedCreateSocket();
    const mirrors = new MirrorSet(primarySocket, store, {
      primaryOptions: {kinds: [1]},
      createSocket,
      secondaryMirrors: [],
    });

    let synced = false;
    const received: string[] = [];
    mirrors.onSynced(() => (synced = true));
    mirrors.onEvent(e => received.push(e.id));

    primarySocket.simulateOpen();
    expect(JSON.parse(primarySocket.sent[0]!)).toEqual(['REQ', 'feed', {kinds: [1]}]);
    expect(mirrors.isSynced()).toBe(false);

    const post = makePost('hello', 1000);
    primarySocket.emitEvent('feed', post);
    primarySocket.emitEose('feed');

    expect(synced).toBe(true);
    expect(mirrors.isSynced()).toBe(true);
    expect(received).toEqual([post.id]);
    expect(mirrors.cachedPosts()).toEqual([post]);
    // No secondary was ever attempted — zero-mirror config never touches createSocket.
    expect(callCount('wss://mirror.onion')).toBe(0);

    const pending = mirrors.publish(makePost('published', 2000));
    const okId = JSON.parse(primarySocket.sent[1]!)[1].id as string;
    primarySocket.emit(JSON.stringify(['OK', okId, true, '']));
    await expect(pending).resolves.toEqual({accepted: true, message: ''});

    mirrors.close();
    expect(primarySocket.closed).toBe(true);
  });

  it('fires onEvent exactly once when both primary and a secondary ingest the same event', () => {
    jest.useFakeTimers();
    try {
      const primarySocket = new FakeRelaySocket();
      const store = new InMemoryEventStore();
      const {createSocket, socketsFor} = trackedCreateSocket();
      const secondarySpec: MirrorSpec = {url: 'wss://mirror1.onion'};
      const received: string[] = [];
      const mirrors = new MirrorSet(primarySocket, store, {
        primaryOptions: {kinds: [1]},
        createSocket,
        secondaryMirrors: [secondarySpec],
        secondaryPlan: () => [{subId: 'recon', filter: {kinds: [1]}}],
        secondaryConnectDelayMs: 10,
      });
      mirrors.onEvent(e => received.push(e.id));

      primarySocket.simulateOpen();
      primarySocket.emitEose('feed'); // primary syncs -> schedules the staggered secondary connect

      jest.advanceTimersByTime(10);
      const secondarySocket = socketsFor(secondarySpec.url)[0]!;
      secondarySocket.simulateOpen();
      expect(JSON.parse(secondarySocket.sent[0]!)).toEqual(['REQ', 'recon', {kinds: [1]}]);
      secondarySocket.emitEose('recon'); // reconcile-only secondary syncs

      // A single real event delivered on the primary's live sub FIRST...
      const post = makePost('shared', 1000);
      primarySocket.emitEvent('feed', post);
      // ...then re-delivered on the secondary's own subscription (as a real mirror would, since the
      // event lives in both relays' histories). Store-level dedup means the secondary's ingest sees
      // it as already-known and never fires its own onEvent.
      secondarySocket.emitEvent('recon', post);

      expect(received).toEqual([post.id]);
      expect(store.size()).toBe(1);
      mirrors.close();
    } finally {
      jest.useRealTimers();
    }
  });

  it('promotes a withholding-flagged secondary to the full live plan (unpinned primary)', () => {
    jest.useFakeTimers();
    try {
      const primarySocket = new FakeRelaySocket();
      const store = new InMemoryEventStore();
      const {createSocket, socketsFor, callCount} = trackedCreateSocket();
      const secondarySpec: MirrorSpec = {url: 'wss://mirror1.onion'};
      const withheldEvents: Array<{withholdingUrl: string; promotedUrl: string | null}> = [];
      const received: string[] = [];
      const mirrors = new MirrorSet(primarySocket, store, {
        primaryOptions: {kinds: [1]},
        createSocket,
        secondaryMirrors: [secondarySpec],
        primaryUrl: 'wss://primary.onion',
        secondaryConnectDelayMs: 10,
        onWithholding: info => withheldEvents.push(info),
      });
      mirrors.onEvent(e => received.push(e.id));

      primarySocket.simulateOpen();
      primarySocket.emitEose('feed'); // primary synced -> connected+synced for the withholding gate

      jest.advanceTimersByTime(10);
      const firstSecondarySocket = socketsFor(secondarySpec.url)[0]!;
      firstSecondarySocket.simulateOpen(); // default secondaryPlan (undefined) -> [] -> syncs immediately
      // handleChildSynced auto-fires resyncFeed() (legacy path, no negentropy) under a fresh sub id.
      const resyncFrame = JSON.parse(firstSecondarySocket.sent[0]!) as [string, string, unknown];
      expect(resyncFrame[0]).toBe('REQ');
      const resyncSubId = resyncFrame[1];

      // The relay this secondary IS honestly reconciling against yields a post the primary never sent.
      // (Ingesting it synchronously cascades straight through to promotion below — no EOSE needed.)
      const withheld = makePost('withheld by primary', 900);
      firstSecondarySocket.emitEvent(resyncSubId, withheld);

      // Delivered once to the app...
      expect(received).toEqual([withheld.id]);
      // ...and attributed as withholding: the secondary is torn down and rebuilt with the FULL plan.
      expect(callCount(secondarySpec.url)).toBe(2);
      expect(withheldEvents).toEqual([
        {withholdingUrl: 'wss://primary.onion', promotedUrl: secondarySpec.url},
      ]);

      const promotedSocket = socketsFor(secondarySpec.url)[1]!;
      promotedSocket.simulateOpen();
      const promotedFrame = JSON.parse(promotedSocket.sent[0]!) as [string, string, {kinds: number[]}];
      // Full live plan now (subId 'feed', not the reconcile-only 'recon'/empty plan) — resumed from
      // the shared store's high-water mark rather than a cold-cache REQ.
      expect(promotedFrame[0]).toBe('REQ');
      expect(promotedFrame[1]).toBe('feed');
      expect(promotedFrame[2].kinds).toEqual([1]);

      mirrors.close();
    } finally {
      jest.useRealTimers();
    }
  });

  it('never demotes a pinned primary even when a secondary reports a withheld feed event', () => {
    jest.useFakeTimers();
    try {
      const primarySocket = new FakeRelaySocket();
      const store = new InMemoryEventStore();
      const {createSocket, socketsFor, callCount} = trackedCreateSocket();
      const secondarySpec: MirrorSpec = {url: 'wss://mirror1.onion'};
      const withheldEvents: unknown[] = [];
      const mirrors = new MirrorSet(primarySocket, store, {
        primaryOptions: {kinds: [1]},
        createSocket,
        secondaryMirrors: [secondarySpec],
        primaryUrl: 'wss://primary.onion',
        pinnedPrimaryUrl: 'wss://primary.onion', // user pinned the primary as preferred
        secondaryConnectDelayMs: 10,
        onWithholding: info => withheldEvents.push(info),
      });

      primarySocket.simulateOpen();
      primarySocket.emitEose('feed');

      jest.advanceTimersByTime(10);
      const secondarySocket = socketsFor(secondarySpec.url)[0]!;
      secondarySocket.simulateOpen();
      const resyncFrame = JSON.parse(secondarySocket.sent[0]!) as [string, string, unknown];
      const resyncSubId = resyncFrame[1];

      const withheld = makePost('withheld but primary is pinned', 900);
      secondarySocket.emitEvent(resyncSubId, withheld);

      // No promotion: the pinned primary is never auto-demoted.
      expect(callCount(secondarySpec.url)).toBe(1);
      expect(withheldEvents).toEqual([]);

      mirrors.close();
    } finally {
      jest.useRealTimers();
    }
  });

  it('publish resolves on the first accepted OK across connected children', async () => {
    jest.useFakeTimers();
    try {
      const primarySocket = new FakeRelaySocket();
      const store = new InMemoryEventStore();
      const {createSocket, socketsFor} = trackedCreateSocket();
      const secondarySpec: MirrorSpec = {url: 'wss://mirror1.onion'};
      const mirrors = new MirrorSet(primarySocket, store, {
        primaryOptions: {kinds: [1]},
        createSocket,
        secondaryMirrors: [secondarySpec],
        secondaryConnectDelayMs: 10,
      });

      primarySocket.simulateOpen();
      primarySocket.emitEose('feed');
      jest.advanceTimersByTime(10);
      const secondarySocket = socketsFor(secondarySpec.url)[0]!;
      secondarySocket.simulateOpen(); // reconcile-only (default empty plan) syncs immediately and connects

      const post = makePost('fan out', 3000);
      const pending = mirrors.publish(post);
      // The secondary answers first with an accept; publish must resolve on it, not wait on the primary.
      const secondaryEventId = JSON.parse(secondarySocket.sent.at(-1)!)[1].id as string;
      secondarySocket.emit(JSON.stringify(['OK', secondaryEventId, true, '']));

      await expect(pending).resolves.toEqual({accepted: true, message: ''});
      mirrors.close();
    } finally {
      jest.useRealTimers();
    }
  });

  it('publish returns offline when no child is connected', async () => {
    const primarySocket = new FakeRelaySocket();
    const store = new InMemoryEventStore();
    const {createSocket} = trackedCreateSocket();
    const mirrors = new MirrorSet(primarySocket, store, {
      primaryOptions: {kinds: [1], publishTimeoutMs: 5},
      createSocket,
      secondaryMirrors: [],
    });
    // Primary socket never opens — its publish call will time out (fast, via a short publishTimeoutMs)
    // and MirrorSet's single-target fast path passes that offline-shaped result straight through.
    jest.useFakeTimers();
    try {
      const pending = mirrors.publish(makePost('nobody home', 4000));
      jest.advanceTimersByTime(5);
      const result = await pending;
      expect(result.accepted).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });

  it('fires onSynced on the first child to sync, before any secondary connects', () => {
    jest.useFakeTimers();
    try {
      const primarySocket = new FakeRelaySocket();
      const store = new InMemoryEventStore();
      const {createSocket} = trackedCreateSocket();
      const mirrors = new MirrorSet(primarySocket, store, {
        primaryOptions: {kinds: [1]},
        createSocket,
        secondaryMirrors: [{url: 'wss://mirror1.onion'}],
        secondaryConnectDelayMs: 10_000,
      });
      let synced = false;
      mirrors.onSynced(() => (synced = true));

      primarySocket.simulateOpen();
      expect(synced).toBe(false);
      primarySocket.emitEose('feed');
      expect(synced).toBe(true); // fired on the primary alone; the secondary hasn't even connected yet

      mirrors.close();
    } finally {
      jest.useRealTimers();
    }
  });

  // ── Fix 2: a connected-but-WITHHOLDING primary (opens, never syncs) must not disable cross-mirror
  //    reconciliation — a bounded wall-clock deadline starts the secondaries anyway. ────────────────
  it('starts secondaries on a wall-clock deadline when the primary connects but never syncs', () => {
    jest.useFakeTimers();
    try {
      const primarySocket = new FakeRelaySocket();
      const store = new InMemoryEventStore();
      const {createSocket, callCount} = trackedCreateSocket();
      const secondarySpec: MirrorSpec = {url: 'wss://mirror1.onion'};
      const mirrors = new MirrorSet(primarySocket, store, {
        primaryOptions: {kinds: [1]},
        createSocket,
        secondaryMirrors: [secondarySpec],
        secondaryConnectDelayMs: 5,
        secondaryStartDeadlineMs: 100,
      });

      primarySocket.simulateOpen(); // connected...
      // ...but the primary NEVER emits EOSE — onSynced never fires (the withholding case).
      jest.advanceTimersByTime(99);
      expect(callCount(secondarySpec.url)).toBe(0); // deadline hasn't elapsed yet

      jest.advanceTimersByTime(2); // deadline fires -> startSecondaries -> staggered connect (index 0)
      expect(callCount(secondarySpec.url)).toBe(1); // secondary attempted despite no primary sync

      mirrors.close();
    } finally {
      jest.useRealTimers();
    }
  });

  it('a primary that DOES sync before the deadline cancels it and does not double-start secondaries', () => {
    jest.useFakeTimers();
    try {
      const primarySocket = new FakeRelaySocket();
      const store = new InMemoryEventStore();
      const {createSocket, callCount} = trackedCreateSocket();
      const secondarySpec: MirrorSpec = {url: 'wss://mirror1.onion'};
      const mirrors = new MirrorSet(primarySocket, store, {
        primaryOptions: {kinds: [1]},
        createSocket,
        secondaryMirrors: [secondarySpec],
        secondaryConnectDelayMs: 5,
        secondaryStartDeadlineMs: 100,
      });

      primarySocket.simulateOpen();
      primarySocket.emitEose('feed'); // primary syncs -> startSecondaries + clears the deadline
      jest.advanceTimersByTime(5);
      expect(callCount(secondarySpec.url)).toBe(1);

      // Advancing past the (now-cancelled) deadline must NOT schedule a second connect attempt.
      jest.advanceTimersByTime(200);
      expect(callCount(secondarySpec.url)).toBe(1);

      mirrors.close();
    } finally {
      jest.useRealTimers();
    }
  });

  // ── Fix 3: a durably-adopted mirror is used WITHOUT a reconnect — newcomers connect, existing
  //    children are left running, dropped children are torn down. ────────────────────────────────
  it('updateSecondaryMirrors connects a newcomer, leaves an existing child untouched, and drops a removed one', () => {
    jest.useFakeTimers();
    try {
      const primarySocket = new FakeRelaySocket();
      const store = new InMemoryEventStore();
      const {createSocket, socketsFor, callCount} = trackedCreateSocket();
      const first: MirrorSpec = {url: 'wss://mirror1.onion'};
      const mirrors = new MirrorSet(primarySocket, store, {
        primaryOptions: {kinds: [1]},
        createSocket,
        secondaryMirrors: [first],
        secondaryConnectDelayMs: 10,
      });

      primarySocket.simulateOpen();
      primarySocket.emitEose('feed'); // primary syncs -> startSecondaries
      jest.advanceTimersByTime(10);
      socketsFor(first.url)[0]!.simulateOpen();
      expect(callCount(first.url)).toBe(1);

      // Organizer publishes a fresh stiq:mirrors adding a second (public) mirror; adopt it live.
      const second: MirrorSpec = {url: 'wss://mirror2.onion'};
      mirrors.updateSecondaryMirrors([first, second]);
      jest.advanceTimersByTime(10);
      expect(callCount(second.url)).toBe(1); // newcomer attempted without a reconnect
      expect(callCount(first.url)).toBe(1); // the already-connected mirror was NOT rebuilt

      // Removing the first from the set tears its child down (deliberate — no auto-reconnect).
      mirrors.updateSecondaryMirrors([second]);
      expect(socketsFor(first.url)[0]!.closed).toBe(true);
      jest.advanceTimersByTime(60_000);
      expect(callCount(first.url)).toBe(1); // torn-down child never auto-reconnects

      mirrors.close();
    } finally {
      jest.useRealTimers();
    }
  });

  // ── Fix 1: a secondary reconciles the FULL display horizon, not the primary's incremental `since`
  //    window — otherwise a primary that withheld OLDER posts is never caught. ─────────────────────
  it('gives secondaries a full-horizon negentropy filter (no incremental `since`)', () => {
    jest.useFakeTimers();
    try {
      const primarySocket = new FakeRelaySocket();
      const store = new InMemoryEventStore();
      const {createSocket, socketsFor} = trackedCreateSocket();
      const secondarySpec: MirrorSpec = {url: 'wss://mirror1.onion'};
      const mirrors = new MirrorSet(primarySocket, store, {
        primaryOptions: {
          plan: () => [], // feed owned by negentropy
          negentropy: primaryNegentropy(store, () => ({kinds: FEED_KINDS, since: 999_999})),
        },
        createSocket,
        secondaryMirrors: [secondarySpec],
        secondaryPlan: () => [],
        secondaryConnectDelayMs: 5,
        secondaryStartDeadlineMs: 20,
        secondaryReconcileLimit: 500,
      });

      primarySocket.simulateOpen();
      // The PRIMARY opens with its incremental since-window NEG-OPEN.
      const primaryNeg = primarySocket.sent.map(s => JSON.parse(s)).find(f => f[0] === 'NEG-OPEN');
      expect(primaryNeg[2]).toEqual({kinds: FEED_KINDS, since: 999_999});

      // Primary never syncs; the deadline starts the (withholding-resistant) secondary.
      jest.advanceTimersByTime(20);
      jest.advanceTimersByTime(5);
      const secondarySocket = socketsFor(secondarySpec.url)[0]!;
      secondarySocket.simulateOpen();

      const secondaryNeg = secondarySocket.sent.map(s => JSON.parse(s)).find(f => f[0] === 'NEG-OPEN');
      expect(secondaryNeg).toBeDefined();
      // Full display horizon: the primary's `since` is gone, bounded by the reconcile limit instead.
      expect(secondaryNeg[2]).toEqual({kinds: FEED_KINDS, limit: 500});
      expect('since' in secondaryNeg[2]).toBe(false);

      mirrors.close();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('fullHorizonNegentropy', () => {
  it('strips the primary incremental `since` and bounds by the display-horizon limit', () => {
    const base: NegentropySyncOptions = {
      subId: 'feed',
      filter: () => ({kinds: [1, 30023], since: 12_345}),
      getItems: () => [],
      fallbackFilter: () => ({kinds: [1, 30023], since: 12_345}),
    };
    const derived = fullHorizonNegentropy(base, [1, 30023], 500);
    const f = typeof derived.filter === 'function' ? derived.filter() : derived.filter;
    expect(f).toEqual({kinds: [1, 30023], limit: 500}); // no `since`
    expect('since' in f).toBe(false);
    expect(derived.fallbackFilter()).toEqual({kinds: [1, 30023], limit: 500});
    expect(derived.getItems).toBe(base.getItems); // reused verbatim (reads the shared store)
    expect(derived.subId).toBe('feed');
  });

  it('preserves an existing cold-cache `limit` (there is no `since` to strip)', () => {
    const base: NegentropySyncOptions = {
      subId: 'feed',
      filter: () => ({kinds: [1], limit: 200}),
      getItems: () => [],
      fallbackFilter: () => ({kinds: [1], limit: 200}),
    };
    const derived = fullHorizonNegentropy(base, [1], 500);
    const f = typeof derived.filter === 'function' ? derived.filter() : derived.filter;
    expect(f).toEqual({kinds: [1], limit: 200}); // the primary's own limit stands, still no `since`
  });

  it('falls back to the provided feedKinds when the base filter carries none', () => {
    const base: NegentropySyncOptions = {
      subId: 'feed',
      filter: () => ({since: 5}) as ReqFilter,
      getItems: () => [],
      fallbackFilter: () => ({since: 5}) as ReqFilter,
    };
    const derived = fullHorizonNegentropy(base, [1, 7, 1111], 300);
    const f = typeof derived.filter === 'function' ? derived.filter() : derived.filter;
    expect(f).toEqual({kinds: [1, 7, 1111], limit: 300});
  });
});
