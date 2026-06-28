import {generateSecretKey, getPublicKey} from 'nostr-tools/pure';
import {buildChannelView} from './view';
import {createChannel, broadcastToChannel, parseChannel} from './channels';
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
    const channelEvent = await createChannel(signer, {name: 'Dispatch'});
    cache.save(channelEvent);
    // The stable channel identity is the NIP-53 addressable coordinate, not the event id.
    const coord = parseChannel(channelEvent)!.id;
    cache.save(await broadcastToChannel(signer, coord, 'hello channel'));

    const owned = buildChannelView(cache, coord, pubkey);
    expect(owned.channel?.name).toBe('Dispatch');
    expect(owned.messages.map(m => m.content)).toEqual(['hello channel']);
    expect(owned.isOwner).toBe(true);

    const visitor = buildChannelView(cache, coord, getPublicKey(generateSecretKey()));
    expect(visitor.isOwner).toBe(false);
  });

  it('returns null channel for an unknown id', () => {
    const view = buildChannelView(new InMemoryEventStore(), 'nope', 'pk');
    expect(view.channel).toBeNull();
    expect(view.messages).toEqual([]);
  });
});
