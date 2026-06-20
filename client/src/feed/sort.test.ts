import {sortFeed, arrangeFeed, feedTags} from './sort';
import type {FeedItem} from './feed';

function item(id: string, createdAt: number, score: number, tags: string[] = []): FeedItem {
  return {id, authorPubkey: 'p', author: 'npub', kind: 1, identifier: id, content: id, tags, createdAt, score};
}

describe('feed sorting', () => {
  const now = 1_000_000;

  it('New orders by recency', () => {
    const items = [item('a', 100, 0), item('b', 300, 0), item('c', 200, 0)];
    expect(sortFeed(items, 'new', now).map(i => i.id)).toEqual(['b', 'c', 'a']);
  });

  it('Top orders by score', () => {
    const items = [item('a', 1, 5), item('b', 1, 20), item('c', 1, 10)];
    expect(sortFeed(items, 'top', now).map(i => i.id)).toEqual(['b', 'c', 'a']);
  });

  it('Hot lets a fresh low-score post outrank an old high-score one', () => {
    const old = item('old', now - 1_000_000, 100); // ~277h old
    const fresh = item('fresh', now, 2);
    expect(sortFeed([old, fresh], 'hot', now).map(i => i.id)).toEqual(['fresh', 'old']);
  });

  it('arrangeFeed filters by tag then sorts', () => {
    const items = [
      item('a', 100, 1, ['news']),
      item('b', 300, 1, ['local']),
      item('c', 200, 1, ['news']),
    ];
    expect(arrangeFeed(items, {tag: 'news', sort: 'new'}, now).map(i => i.id)).toEqual(['c', 'a']);
  });

  it('feedTags counts tags, most common first', () => {
    const items = [item('a', 1, 0, ['news', 'local']), item('b', 1, 0, ['news'])];
    expect(feedTags(items)).toEqual([
      {tag: 'news', count: 2},
      {tag: 'local', count: 1},
    ]);
  });
});
