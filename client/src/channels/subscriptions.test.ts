import {buildSubscriptionList, parseSubscriptions, subscribedChannelIds} from './subscriptions';
import {InMemoryEventStore} from '../nostr/store';
import {Kind} from '../nostr/events';
import type {Event} from '../nostr/events';

function ev(partial: Partial<Event> & {kind: number; tags: string[][]; pubkey: string; created_at: number}): Event {
  return {id: Math.random().toString(36).slice(2), content: '', sig: '', ...partial} as Event;
}

describe('channel subscriptions (NIP-51)', () => {
  it('builds a kind-10009 list with deduped a tags', () => {
    const unsigned = buildSubscriptionList(['c1', 'c2', 'c1']);
    expect(unsigned.kind).toBe(Kind.ChannelSubscriptions);
    expect(unsigned.tags).toEqual([['a', 'c1'], ['a', 'c2']]);
  });

  it('round-trips through parseSubscriptions', () => {
    const unsigned = buildSubscriptionList(['a', 'b']);
    const event = ev({...unsigned, pubkey: 'u1', created_at: 1});
    expect(parseSubscriptions(event)).toEqual(['a', 'b']);
  });

  it('latest list wins in the store', () => {
    const store = new InMemoryEventStore();
    store.save(ev({...buildSubscriptionList(['a']), pubkey: 'u1', created_at: 100}));
    store.save(ev({...buildSubscriptionList(['a', 'b']), pubkey: 'u1', created_at: 200}));
    // A different user's list must not bleed in.
    store.save(ev({...buildSubscriptionList(['z']), pubkey: 'u2', created_at: 300}));
    expect(subscribedChannelIds(store, 'u1').sort()).toEqual(['a', 'b']);
  });

  it('returns empty when the user has no list', () => {
    const store = new InMemoryEventStore();
    expect(subscribedChannelIds(store, 'nobody')).toEqual([]);
    expect(subscribedChannelIds(store, undefined)).toEqual([]);
  });
});
