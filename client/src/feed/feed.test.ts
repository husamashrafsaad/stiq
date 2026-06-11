import {generateSecretKey, getPublicKey, type Event} from 'nostr-tools/pure';
import {nip19} from 'nostr-tools';
import {buildFeed, toFeedItem, itemsWithTag} from './feed';
import {InMemoryEventStore} from '../nostr/store';

function post(id: string, createdAt: number, tags: string[][] = []): Event {
  return {id, pubkey: 'a'.repeat(64), created_at: createdAt, kind: 1, tags, content: id, sig: 's'};
}

const modPub = getPublicKey(generateSecretKey());
const modNpub = nip19.npubEncode(modPub);

function report(postId: string): Event {
  return {
    id: `r-${postId}`,
    pubkey: modPub,
    created_at: 100,
    kind: 1984,
    tags: [['e', postId, 'other']],
    content: '',
    sig: 's',
  };
}

describe('feed view-model', () => {
  it('maps an event to a feed item with npub + tags', () => {
    const item = toFeedItem(post('A', 1, [['t', 'news']]));
    expect(item.id).toBe('A');
    expect(item.author).toBe(nip19.npubEncode('a'.repeat(64)));
    expect(item.tags).toEqual(['news']);
  });

  it('builds the main feed excluding moderated posts and logs them', () => {
    const store = new InMemoryEventStore();
    store.save(post('A', 300, [['t', 'news']]));
    store.save(post('B', 200));
    store.save(report('B'));

    const feed = buildFeed(store, [modNpub]);
    expect(feed.items.map(i => i.id)).toEqual(['A']);
    expect(feed.log).toHaveLength(1);
    expect(feed.log[0]!.item.id).toBe('B');
    expect(feed.log[0]!.moderatorNpub).toBe(modNpub);
  });

  it('filters items by tag', () => {
    const items = [toFeedItem(post('A', 1, [['t', 'news']])), toFeedItem(post('B', 2))];
    expect(itemsWithTag(items, 'news').map(i => i.id)).toEqual(['A']);
  });
});
