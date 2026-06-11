import {getPublicKey, generateSecretKey, type Event} from 'nostr-tools/pure';
import {nip19} from 'nostr-tools';
import {buildProfile} from './profile';
import {InMemoryEventStore} from '../nostr/store';

const owner = getPublicKey(generateSecretKey());

function ev(kind: number, pubkey: string, content: string, id: string): Event {
  return {id, pubkey, created_at: 1, kind, tags: [], content, sig: 's'};
}

describe('buildProfile', () => {
  it('aggregates metadata and owned channels', () => {
    const store = new InMemoryEventStore();
    store.save(ev(0, owner, JSON.stringify({name: 'Ada', about: 'hi'}), 'meta1'));
    store.save(ev(40, owner, JSON.stringify({name: 'Ada News'}), 'chan1'));
    store.save(ev(40, owner, JSON.stringify({name: 'Ada Notes'}), 'chan2'));
    // Someone else's channel must not appear on Ada's profile.
    store.save(ev(40, getPublicKey(generateSecretKey()), JSON.stringify({name: 'Other'}), 'chanX'));

    const profile = buildProfile(store, owner);
    expect(profile.npub).toBe(nip19.npubEncode(owner));
    expect(profile.name).toBe('Ada');
    expect(profile.channels.map(c => c.name).sort()).toEqual(['Ada News', 'Ada Notes']);
  });

  it('handles a profile with no metadata or channels', () => {
    const profile = buildProfile(new InMemoryEventStore(), owner);
    expect(profile.name).toBeUndefined();
    expect(profile.channels).toEqual([]);
  });
});
