import {generateSecretKey, getPublicKey} from 'nostr-tools/pure';
import {buildChannelView} from './view';
import {createChannel, broadcastToChannel} from './channels';
import {KeyStore, InMemorySecureStorage} from '../keys/keystore';
import {InMemoryEventStore} from '../nostr/store';

async function owner() {
  const store = new KeyStore(new InMemorySecureStorage());
  const sk = generateSecretKey();
  await store.enroll(sk);
  return {signer: store, pubkey: getPublicKey(sk)};
}

describe('buildChannelView', () => {
  it('assembles a channel + its messages and owner flag', async () => {
    const {signer, pubkey} = await owner();
    const cache = new InMemoryEventStore();
    const channel = await createChannel(signer, {name: 'Dispatch'});
    cache.save(channel);
    cache.save(await broadcastToChannel(signer, channel.id, 'hello channel'));

    const owned = buildChannelView(cache, channel.id, pubkey);
    expect(owned.channel?.name).toBe('Dispatch');
    expect(owned.messages.map(m => m.content)).toEqual(['hello channel']);
    expect(owned.isOwner).toBe(true);

    const visitor = buildChannelView(cache, channel.id, getPublicKey(generateSecretKey()));
    expect(visitor.isOwner).toBe(false);
  });

  it('returns null channel for an unknown id', () => {
    const view = buildChannelView(new InMemoryEventStore(), 'nope', 'pk');
    expect(view.channel).toBeNull();
    expect(view.messages).toEqual([]);
  });
});
