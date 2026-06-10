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
});
