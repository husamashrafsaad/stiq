import {generateSecretKey, getPublicKey, type Event} from 'nostr-tools/pure';
import {nip19} from 'nostr-tools';
import {InMemoryEventStore} from '../nostr/store';
import {buildModLog, filterModLog, moderatorsInLog} from './modlog';

const modPub = getPublicKey(generateSecretKey());
const modNpub = nip19.npubEncode(modPub);
const mods = [modNpub];

function post(id: string, pubkey = 'author', content = 'hello'): Event {
  return {id, pubkey, created_at: 10, kind: 1, tags: [], content, sig: 's'};
}
function comment(id: string, pubkey = 'author'): Event {
  return {id, pubkey, created_at: 10, kind: 1111, tags: [], content: 'a comment', sig: 's'};
}
function report(targetId: string, createdAt: number, content = '', extra: string[][] = []): Event {
  return {
    id: `rep-${targetId}-${createdAt}`,
    pubkey: modPub,
    created_at: createdAt,
    kind: 1984,
    tags: [['e', targetId, 'spam'], ...extra],
    content,
    sig: 's',
  };
}
function muteList(muted: string[], createdAt: number): Event {
  return {
    id: `mute-${createdAt}`,
    pubkey: modPub,
    created_at: createdAt,
    kind: 10000,
    tags: muted.map(p => ['p', p]),
    content: '',
    sig: 's',
  };
}

describe('buildModLog', () => {
  it('records post hides, comment hides, restores, and user hides', () => {
    const store = new InMemoryEventStore();
    store.save(post('P1'));
    store.save(comment('C1'));
    store.save(report('P1', 100, 'off-topic'));
    store.save(report('C1', 110));
    store.save(report('P1', 120, '', [['stiq-action', 'restore']]));
    store.save(muteList(['spammer'], 130));

    const log = buildModLog(store, mods);
    // newest first
    expect(log.map(e => [e.action, e.targetType, e.target])).toEqual([
      ['hide', 'user', 'spammer'],
      ['restore', 'post', 'P1'],
      ['hide', 'comment', 'C1'],
      ['hide', 'post', 'P1'],
    ]);
    expect(log.find(e => e.target === 'P1' && e.action === 'hide')?.reason).toBe('off-topic');
    // The NIP-56 report type rides through as `reportType` (surfaced as a flair tag in the UI).
    expect(log.find(e => e.target === 'P1' && e.action === 'hide')?.reportType).toBe('spam');
    expect(log.find(e => e.targetType === 'comment')?.targetContent).toBe('a comment');
  });

  it('ignores actions from non-moderators', () => {
    const store = new InMemoryEventStore();
    const stranger: Event = {...report('P1', 100), pubkey: 'stranger', id: 'x'};
    store.save(stranger);
    expect(buildModLog(store, mods)).toHaveLength(0);
  });
});

describe('filterModLog', () => {
  function sampleStore(): InMemoryEventStore {
    const store = new InMemoryEventStore();
    store.save(post('P1', 'author', 'the quick brown fox'));
    store.save(report('P1', 100, 'spammy'));
    store.save(muteList(['spammer'], 130));
    return store;
  }

  it('filters by action and target type', () => {
    const log = buildModLog(sampleStore(), mods);
    expect(filterModLog(log, {targetType: 'user'}).map(e => e.target)).toEqual(['spammer']);
    expect(filterModLog(log, {action: 'hide', targetType: 'post'}).map(e => e.target)).toEqual([
      'P1',
    ]);
  });

  it('searches content and reason', () => {
    const log = buildModLog(sampleStore(), mods);
    expect(filterModLog(log, {search: 'brown fox'}).map(e => e.target)).toEqual(['P1']);
    expect(filterModLog(log, {search: 'spammy'}).map(e => e.target)).toEqual(['P1']);
    expect(filterModLog(log, {search: 'nothing-here'})).toHaveLength(0);
  });

  it('filters by date window', () => {
    const log = buildModLog(sampleStore(), mods);
    expect(filterModLog(log, {since: 120}).map(e => e.target)).toEqual(['spammer']);
    expect(filterModLog(log, {until: 120}).map(e => e.target)).toEqual(['P1']);
  });
});

describe('moderatorsInLog', () => {
  it('lists distinct moderators', () => {
    const store = new InMemoryEventStore();
    store.save(report('P1', 100));
    const found = moderatorsInLog(buildModLog(store, mods));
    expect(found).toEqual([{pubkey: modPub, npub: modNpub}]);
  });
});
