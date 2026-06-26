import {generateSecretKey, getPublicKey, type Event} from 'nostr-tools/pure';
import {nip19} from 'nostr-tools';
import {filterFeed, buildModeratedFeed} from './filter';
import {InMemoryEventStore} from '../nostr/store';

function post(id: string, createdAt: number): Event {
  return {id, pubkey: 'author', created_at: createdAt, kind: 1, tags: [], content: id, sig: 's'};
}

function report(pubkey: string, postId: string, createdAt = 100): Event {
  return {
    id: `r-${postId}`,
    pubkey,
    created_at: createdAt,
    kind: 1984,
    tags: [['e', postId, 'other']],
    content: '',
    sig: 's',
  };
}

const modPub = getPublicKey(generateSecretKey());
const modNpub = nip19.npubEncode(modPub);
const mods = [modNpub];

describe('filterFeed', () => {
  it('hides a post reported by a moderator and logs it with attribution', () => {
    const posts = [post('A', 300), post('B', 200), post('C', 100)];
    const reports = [report(modPub, 'B')];

    const {visible, moderationLog} = filterFeed(posts, reports, mods);

    expect(visible.map(p => p.id)).toEqual(['A', 'C']); // newest first, B removed
    expect(moderationLog).toHaveLength(1);
    expect(moderationLog[0]!.post.id).toBe('B');
    expect(moderationLog[0]!.moderatorNpub).toBe(modNpub);
  });

  it('ignores reports from non-moderators', () => {
    const stranger = getPublicKey(generateSecretKey());
    const {visible, moderationLog} = filterFeed([post('A', 1)], [report(stranger, 'A')], mods);
    expect(visible.map(p => p.id)).toEqual(['A']);
    expect(moderationLog).toHaveLength(0);
  });

  it('ignores reports that reference an unknown post', () => {
    const {visible} = filterFeed([post('A', 1)], [report(modPub, 'ghost')], mods);
    expect(visible.map(p => p.id)).toEqual(['A']);
  });

  it('attributes a post to the earliest moderator report', () => {
    const mod2 = getPublicKey(generateSecretKey());
    const mods2 = [modNpub, nip19.npubEncode(mod2)];
    const reports = [report(mod2, 'A', 500), report(modPub, 'A', 200)];
    const {moderationLog} = filterFeed([post('A', 1)], reports, mods2);
    expect(moderationLog[0]!.moderatorPubkey).toBe(modPub); // earliest (created_at 200)
  });
});

function restore(pubkey: string, postId: string, createdAt: number): Event {
  return {
    id: `restore-${postId}-${createdAt}`,
    pubkey,
    created_at: createdAt,
    kind: 1984,
    tags: [['e', postId], ['stiq-action', 'restore']],
    content: '',
    sig: 's',
  };
}

function muteList(pubkey: string, muted: string[], createdAt: number): Event {
  return {
    id: `mute-${pubkey}-${createdAt}`,
    pubkey,
    created_at: createdAt,
    kind: 10000,
    tags: muted.map(p => ['p', p]),
    content: '',
    sig: 's',
  };
}

describe('restore (un-hide)', () => {
  it('a later restore makes a hidden post visible again', () => {
    const reports = [report(modPub, 'A', 100), restore(modPub, 'A', 200)];
    const {visible, moderationLog} = filterFeed([post('A', 1)], reports, mods);
    expect(visible.map(p => p.id)).toEqual(['A']);
    expect(moderationLog).toHaveLength(0);
  });

  it('a hide after a restore hides it again (latest action wins)', () => {
    const reports = [report(modPub, 'A', 100), restore(modPub, 'A', 200), report(modPub, 'A', 300)];
    const {visible, moderationLog} = filterFeed([post('A', 1)], reports, mods);
    expect(visible).toHaveLength(0);
    expect(moderationLog).toHaveLength(1);
  });
});

describe('global user-hide', () => {
  it('hides posts authored by a moderator-muted user', () => {
    const store = new InMemoryEventStore();
    const spam = {...post('S', 50), pubkey: 'spammer'};
    store.save(spam);
    store.save(muteList(modPub, ['spammer'], 100));
    const {visible, moderationLog} = buildModeratedFeed(store, mods);
    expect(visible.map(p => p.id)).toEqual([]);
    expect(moderationLog.map(e => e.post.id)).toEqual(['S']);
    expect(moderationLog[0]!.moderatorPubkey).toBe(modPub);
  });

  it('ignores mute lists from non-moderators', () => {
    const store = new InMemoryEventStore();
    store.save({...post('S', 50), pubkey: 'spammer'});
    store.save(muteList('random-user', ['spammer'], 100));
    const {visible} = buildModeratedFeed(store, mods);
    expect(visible.map(p => p.id)).toEqual(['S']);
  });
});

describe('buildModeratedFeed', () => {
  it('derives the feed from the cache', () => {
    const store = new InMemoryEventStore();
    store.save(post('A', 300));
    store.save(post('B', 200));
    store.save(report(modPub, 'B'));

    const {visible, moderationLog} = buildModeratedFeed(store, mods);
    expect(visible.map(p => p.id)).toEqual(['A']);
    expect(moderationLog.map(e => e.post.id)).toEqual(['B']);
  });
});
