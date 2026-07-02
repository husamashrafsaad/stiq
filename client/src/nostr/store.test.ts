import {InMemoryEventStore, SwappableEventStore} from './store';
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

  it('queries multiple kinds together, newest-first across buckets', () => {
    const s = new InMemoryEventStore();
    s.save(ev('post', 1, 100));
    s.save(ev('react', 7, 400));
    s.save(ev('article', 30023, 200));
    s.save(ev('mute', 10000, 300)); // a kind NOT requested
    const out = s.query({kinds: [1, 7, 30023]});
    expect(out.map(e => e.id)).toEqual(['react', 'article', 'post']);
  });

  it('returns an empty array for a kind with no events', () => {
    const s = new InMemoryEventStore();
    s.save(ev('a', 1, 100));
    expect(s.query({kinds: [9999]})).toEqual([]);
  });

  it('keeps the kind index consistent after remove', () => {
    const s = new InMemoryEventStore();
    s.save(ev('a', 1, 100));
    s.save(ev('b', 1, 200));
    expect(s.remove('b')).toBe(true);
    expect(s.query({kinds: [1]}).map(e => e.id)).toEqual(['a']);
    // Removing the last event of a kind leaves a clean (empty) result, not a stale hit.
    expect(s.remove('a')).toBe(true);
    expect(s.query({kinds: [1]})).toEqual([]);
    expect(s.remove('a')).toBe(false); // already gone
  });

  it('clear() empties both the id map and the kind index', () => {
    const s = new InMemoryEventStore();
    s.save(ev('a', 1, 100));
    s.save(ev('b', 7, 200));
    s.clear();
    expect(s.size()).toBe(0);
    expect(s.query({kinds: [1]})).toEqual([]);
    expect(s.query({kinds: [7]})).toEqual([]);
    // The index is usable again after clear (no leaked buckets).
    s.save(ev('c', 1, 300));
    expect(s.query({kinds: [1]}).map(e => e.id)).toEqual(['c']);
  });

  it('filters by author within a kind query', () => {
    const s = new InMemoryEventStore();
    const a = ev('a', 1, 100); a.pubkey = 'alice';
    const b = ev('b', 1, 200); b.pubkey = 'bob';
    s.save(a);
    s.save(b);
    expect(s.query({kinds: [1], authors: ['bob']}).map(e => e.id)).toEqual(['b']);
  });
});

describe('SwappableEventStore', () => {
  it('delegates to the inner store and swaps it on setInner', () => {
    const a = new InMemoryEventStore();
    a.save(ev('a1', 1, 100));
    const wrap = new SwappableEventStore(a);
    expect(wrap.query({kinds: [1]}).map(e => e.id)).toEqual(['a1']);

    const b = new InMemoryEventStore();
    b.save(ev('b1', 1, 200));
    wrap.setInner(b);
    // Reads now come from B; A's events are no longer visible through the wrapper.
    expect(wrap.query({kinds: [1]}).map(e => e.id)).toEqual(['b1']);
    // A write through the wrapper lands in the current inner (B).
    wrap.save(ev('b2', 1, 300));
    expect(b.has('b2')).toBe(true);
    expect(a.has('b2')).toBe(false);
  });

  it('version strictly increases across a swap so upstream caches invalidate', () => {
    const a = new InMemoryEventStore();
    a.save(ev('a1', 1, 100)); // bumps A's version
    const wrap = new SwappableEventStore(a);
    const before = wrap.version();
    const beforeKind = wrap.versionOf([1]);

    // A fresh inner store starts its own counters at 0, but the wrapper's base must keep the
    // combined version moving forward so the feed cache can't mistake B for an unchanged A.
    wrap.setInner(new InMemoryEventStore());
    expect(wrap.version()).toBeGreaterThan(before);
    expect(wrap.versionOf([1])).toBeGreaterThan(beforeKind);
  });
});
