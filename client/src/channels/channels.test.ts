import {generateSecretKey, getPublicKey, verifyEvent} from 'nostr-tools/pure';
import {
  createChannel,
  broadcastToChannel,
  parseChannel,
  messageChannelId,
  channelMessages,
  getChannel,
} from './channels';
import {KeyStore, InMemorySecureStorage} from '../keys/keystore';
import {InMemoryEventStore} from '../nostr/store';

async function ownerStore() {
  const store = new KeyStore(new InMemorySecureStorage());
  const sk = generateSecretKey();
  await store.enroll(sk);
  return {store, pubkey: getPublicKey(sk)};
}

describe('channels (NIP-28)', () => {
  it('creates an account-owned channel (kind 40)', async () => {
    const {store, pubkey} = await ownerStore();
    const event = await createChannel(store, {name: 'Dispatch', about: 'updates'});

    expect(verifyEvent(event)).toBe(true);
    expect(event.kind).toBe(40);
    const channel = parseChannel(event)!;
    expect(channel.owner).toBe(pubkey); // attached to the creator's account
    expect(channel.name).toBe('Dispatch');
  });

  it('broadcasts and reads messages by channel id', async () => {
    const {store} = await ownerStore();
    const cache = new InMemoryEventStore();

    const m1 = await broadcastToChannel(store, 'chan1', 'first');
    const m2 = await broadcastToChannel(store, 'chan1', 'second');
    const other = await broadcastToChannel(store, 'chan2', 'elsewhere');
    expect(m1.kind).toBe(42);
    expect(messageChannelId(m1)).toBe('chan1');

    cache.save({...m1, created_at: 1});
    cache.save({...m2, created_at: 2});
    cache.save({...other, created_at: 1});

    expect(channelMessages(cache, 'chan1').map(m => m.content)).toEqual(['first', 'second']);
  });

  it('rejects an empty channel message', async () => {
    const {store} = await ownerStore();
    expect(() => broadcastToChannel(store, 'chan1', '   ')).toThrow(/empty/);
  });

  it('resolves a channel definition by id from the cache', async () => {
    const {store} = await ownerStore();
    const cache = new InMemoryEventStore();
    const create = await createChannel(store, {name: 'Dispatch'});
    cache.save(create);
    expect(getChannel(cache, create.id)?.name).toBe('Dispatch');
  });
});
