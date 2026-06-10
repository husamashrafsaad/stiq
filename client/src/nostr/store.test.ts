import {InMemoryEventStore} from './store';
import type {Event} from 'nostr-tools/pure';

function ev(id: string, kind: number, createdAt: number): Event {
  return {
    id,
    pubkey: 'pk',
    created_at: createdAt,
    kind,
    tags: [],
    content: '',
    sig: 'sig',
  };
}

describe('InMemoryEventStore', () => {
  it('dedupes by id', () => {
    const s = new InMemoryEventStore();
    expect(s.save(ev('a', 1, 100))).toBe(true);
    expect(s.save(ev('a', 1, 100))).toBe(false);
    expect(s.size()).toBe(1);
  });

  it('returns posts newest-first and filters by kind', () => {
    const s = new InMemoryEventStore();
    s.save(ev('a', 1, 100));
    s.save(ev('b', 1, 300));
    s.save(ev('c', 1, 200));
    s.save(ev('vote', 7, 999)); // reaction, not a post
    const posts = s.getPosts();
    expect(posts.map(p => p.id)).toEqual(['b', 'c', 'a']);
  });

  it('honors limit', () => {
    const s = new InMemoryEventStore();
    s.save(ev('a', 1, 100));
    s.save(ev('b', 1, 200));
    s.save(ev('c', 1, 300));
    expect(s.getPosts(2).map(p => p.id)).toEqual(['c', 'b']);
  });
});
