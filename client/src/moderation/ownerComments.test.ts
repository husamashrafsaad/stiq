import {
  buildMuteList,
  blockedPubkeys,
  ownerReportedIds,
  ownerModerationFor,
  isCommentHidden,
} from './ownerComments';
import {buildRemoveReport} from './report';
import {InMemoryEventStore} from '../nostr/store';
import {Kind} from '../nostr/events';
import type {Event} from '../nostr/events';

function ev(p: Partial<Event> & {kind: number; pubkey: string; tags: string[][]; created_at: number}): Event {
  return {id: Math.random().toString(36).slice(2), content: '', sig: '', ...p} as Event;
}
function comment(id: string, pubkey: string): Event {
  return {id, pubkey, kind: Kind.Post, tags: [], content: 'c', created_at: 1, sig: ''} as Event;
}

describe('owner comment moderation', () => {
  it('builds + parses a mute list (latest wins)', () => {
    const store = new InMemoryEventStore();
    store.save(ev({...buildMuteList(['a']), pubkey: 'owner', created_at: 100}));
    store.save(ev({...buildMuteList(['a', 'b']), pubkey: 'owner', created_at: 200}));
    store.save(ev({...buildMuteList(['z']), pubkey: 'other', created_at: 300}));
    expect([...blockedPubkeys(store, 'owner')].sort()).toEqual(['a', 'b']);
  });

  it('collects only the owner-authored reports', () => {
    const store = new InMemoryEventStore();
    store.save(ev({...buildRemoveReport('c1'), pubkey: 'owner', created_at: 1}));
    store.save(ev({...buildRemoveReport('c2'), pubkey: 'someone-else', created_at: 1}));
    const reported = ownerReportedIds(store, 'owner');
    expect(reported.has('c1')).toBe(true);
    expect(reported.has('c2')).toBe(false);
  });

  it('hides comments that are owner-reported or authored by a blocked user', () => {
    const store = new InMemoryEventStore();
    store.save(ev({...buildRemoveReport('bad1'), pubkey: 'owner', created_at: 1}));
    store.save(ev({...buildMuteList(['troll']), pubkey: 'owner', created_at: 1}));
    const mod = ownerModerationFor(store, 'owner');
    expect(isCommentHidden(comment('bad1', 'u1'), mod)).toBe(true);   // reported
    expect(isCommentHidden(comment('ok1', 'troll'), mod)).toBe(true); // blocked author
    expect(isCommentHidden(comment('ok2', 'friend'), mod)).toBe(false);
  });

  it('no owner → nothing hidden', () => {
    const store = new InMemoryEventStore();
    const mod = ownerModerationFor(store, undefined);
    expect(isCommentHidden(comment('x', 'y'), mod)).toBe(false);
  });
});
