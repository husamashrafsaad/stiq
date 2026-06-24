import {finalizeEvent, generateSecretKey, getPublicKey, type Event} from 'nostr-tools/pure';
import {RelayClient} from './RelayClient';
import {InMemoryEventStore} from './store';
import {FakeRelaySocket} from './socket.fake';

function makePost(content: string, createdAt: number): Event {
  const sk = generateSecretKey();
  getPublicKey(sk);
  return finalizeEvent(
    {kind: 1, created_at: createdAt, tags: [['t', 'general']], content},
    sk,
  );
}

describe('RelayClient', () => {
  it('subscribes to the configured kinds when the socket opens', () => {
    const socket = new FakeRelaySocket();
    const client = new RelayClient(socket, new InMemoryEventStore(), {kinds: [1, 7, 1059]});
    expect(client.isSynced()).toBe(false);
    socket.simulateOpen();
    expect(socket.sent).toHaveLength(1);
    expect(JSON.parse(socket.sent[0]!)).toEqual(['REQ', 'feed', {kinds: [1, 7, 1059]}]);
  });

  it('omits since on a cold cache but applies the configured limit', () => {
    const socket = new FakeRelaySocket();
    new RelayClient(socket, new InMemoryEventStore(), {kinds: [1], limit: 500});
    socket.simulateOpen();
    expect(JSON.parse(socket.sent[0]!)).toEqual(['REQ', 'feed', {kinds: [1], limit: 500}]);
  });

  it('requests only events since the cache high-water mark (minus overlap)', () => {
    const socket = new FakeRelaySocket();
    const store = new InMemoryEventStore();
    store.save(makePost('old', 9_000));
    store.save(makePost('newest', 10_000));
    new RelayClient(socket, store, {kinds: [1], overlapSeconds: 300});
    socket.simulateOpen();
    // since = newest created_at (10_000) - overlap (300) = 9_700
    expect(JSON.parse(socket.sent[0]!)).toEqual(['REQ', 'feed', {kinds: [1], since: 9_700}]);
  });

  it('opens every subscription from a custom plan and syncs once all EOSE', () => {
    const socket = new FakeRelaySocket();
    const client = new RelayClient(socket, new InMemoryEventStore(), {
      plan: () => [
        {subId: 'feed', filter: {kinds: [1, 7]}},
        {subId: 'dm', filter: {kinds: [1059], '#p': ['abc']}},
      ],
    });
    let synced = false;
    client.onSynced(() => (synced = true));
    socket.simulateOpen();
    expect(socket.sent.map(s => JSON.parse(s))).toEqual([
      ['REQ', 'feed', {kinds: [1, 7]}],
      ['REQ', 'dm', {kinds: [1059], '#p': ['abc']}],
    ]);
    socket.emitEose('feed');
    expect(synced).toBe(false); // dm still pending
    socket.emitEose('dm');
    expect(synced).toBe(true);
  });

  it('validates, dedupes, caches, and notifies on real signed events', () => {
    const socket = new FakeRelaySocket();
    const store = new InMemoryEventStore();
    const client = new RelayClient(socket, store);
    const received: string[] = [];
    client.onEvent(e => received.push(e.id));

    socket.simulateOpen();
    const post = makePost('hello over tor', 1000);
    socket.emitEvent('feed', post);
    socket.emitEvent('feed', post); // duplicate

    expect(store.size()).toBe(1);
    expect(received).toEqual([post.id]);
  });

  it('fires onSeen for every received event including duplicate echoes', () => {
    const socket = new FakeRelaySocket();
    const store = new InMemoryEventStore();
    const client = new RelayClient(socket, store);
    const seen: string[] = [];
    const stored: string[] = [];
    client.onSeen(e => seen.push(e.id));
    client.onEvent(e => stored.push(e.id));

    socket.simulateOpen();
    const post = makePost('echo of our own write', 1000);
    socket.emitEvent('feed', post);
    socket.emitEvent('feed', post); // duplicate — e.g. relay echoing our optimistic write back

    // onEvent dedupes (store changed once); onSeen fires for BOTH so echo-confirmation works
    // even though the event is already in the store.
    expect(stored).toEqual([post.id]);
    expect(seen).toEqual([post.id, post.id]);
  });

  it('drops events with a forged signature', () => {
    const socket = new FakeRelaySocket();
    const store = new InMemoryEventStore();
    const client = new RelayClient(socket, store);
    socket.simulateOpen();

    const valid = makePost('hello', 1000);
    // Build a fresh object (no spread) so nostr-tools' cached "verified" flag is not
    // carried over, then give it an invalid signature.
    const forged: Event = {
      id: valid.id,
      pubkey: valid.pubkey,
      created_at: valid.created_at,
      kind: valid.kind,
      tags: valid.tags,
      content: valid.content,
      sig: '00'.repeat(64),
    };
    client.ingest(forged);

    expect(store.size()).toBe(0);
  });

  it('marks synced on EOSE', () => {
    const socket = new FakeRelaySocket();
    const client = new RelayClient(socket, new InMemoryEventStore());
    let synced = false;
    client.onSynced(() => (synced = true));
    socket.simulateOpen();
    expect(client.isSynced()).toBe(false);
    socket.emitEose('feed');
    expect(synced).toBe(true);
    expect(client.isSynced()).toBe(true);
  });

  it('serves the feed from cache after going offline', () => {
    const socket = new FakeRelaySocket();
    const store = new InMemoryEventStore();
    const client = new RelayClient(socket, store);
    socket.simulateOpen();
    socket.emitEvent('feed', makePost('older', 1000));
    socket.emitEvent('feed', makePost('newer', 2000));

    // Connection drops.
    client.close();
    expect(socket.closed).toBe(true);

    // Feed still readable from cache, newest first.
    const cached = client.cachedPosts();
    expect(cached.map(e => e.content)).toEqual(['newer', 'older']);
  });

  it('publishes an event and resolves with the OK frame, caching on accept', async () => {
    const socket = new FakeRelaySocket();
    const store = new InMemoryEventStore();
    const client = new RelayClient(socket, store, {publishTimeoutMs: 1000});
    socket.simulateOpen();

    const event = makePost('publish me', 5000);
    const pending = client.publish(event);
    socket.emit(JSON.stringify(['OK', event.id, true, 'stored']));

    const result = await pending;
    expect(result.accepted).toBe(true);
    expect(store.has(event.id)).toBe(true); // optimistic local cache
    // The EVENT frame was actually sent.
    expect(socket.sent.some(s => s.startsWith('["EVENT"'))).toBe(true);
  });

  it('reports a rejected publish and does not cache it', async () => {
    const socket = new FakeRelaySocket();
    const store = new InMemoryEventStore();
    const client = new RelayClient(socket, store, {publishTimeoutMs: 1000});
    socket.simulateOpen();

    const event = makePost('blocked', 5000);
    const pending = client.publish(event);
    socket.emit(JSON.stringify(['OK', event.id, false, 'blocked: not a member']));

    const result = await pending;
    expect(result.accepted).toBe(false);
    expect(result.message).toMatch(/not a member/);
    expect(store.has(event.id)).toBe(false);
  });
});
