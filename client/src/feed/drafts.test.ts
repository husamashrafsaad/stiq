import {DraftStore, newDraftId, draftLocationLabel, inProgressDraftId} from './drafts';
import {InMemorySecureStorage} from '../keys/keystore';

describe('DraftStore', () => {
  it('saves and retrieves a draft', async () => {
    const store = new DraftStore(new InMemorySecureStorage());
    const draft = {id: newDraftId(), title: 'Test', content: 'Hello', tags: ['news'], savedAt: Date.now()};
    await store.save(draft);
    const all = await store.all();
    expect(all).toHaveLength(1);
    expect(all[0]!.title).toBe('Test');
  });

  it('updates an existing draft by id', async () => {
    const store = new DraftStore(new InMemorySecureStorage());
    const id = newDraftId();
    await store.save({id, title: 'v1', content: 'a', tags: [], savedAt: 1});
    await store.save({id, title: 'v2', content: 'b', tags: [], savedAt: 2});
    const all = await store.all();
    expect(all).toHaveLength(1);
    expect(all[0]!.title).toBe('v2');
  });

  it('deletes a draft by id', async () => {
    const store = new DraftStore(new InMemorySecureStorage());
    const id = newDraftId();
    await store.save({id, title: 'to delete', content: '', tags: [], savedAt: 1});
    await store.delete(id);
    expect(await store.all()).toHaveLength(0);
  });

  it('returns empty array with null storage', async () => {
    const store = new DraftStore(null);
    expect(await store.all()).toEqual([]);
  });

  it('round-trips a channel-located draft (No.7)', async () => {
    const store = new DraftStore(new InMemorySecureStorage());
    const id = newDraftId();
    await store.save({
      id,
      title: '',
      content: 'wip channel post',
      tags: [],
      savedAt: 1,
      location: {kind: 'channel', channelId: 'chan1', channelType: 'public', channelName: '#general'},
    });
    const all = await store.all();
    expect(all[0]!.location).toEqual({
      kind: 'channel',
      channelId: 'chan1',
      channelType: 'public',
      channelName: '#general',
    });
  });
});

describe('draftLocationLabel', () => {
  it('labels the feed (incl. legacy drafts with no location)', () => {
    expect(draftLocationLabel()).toBe('Feed');
    expect(draftLocationLabel({kind: 'feed'})).toBe('Feed');
  });

  it('labels each channel type', () => {
    expect(draftLocationLabel({kind: 'channel', channelId: 'c', channelType: 'public', channelName: '#g'})).toBe('#g · public channel');
    expect(draftLocationLabel({kind: 'channel', channelId: 'c', channelType: 'private', channelName: 'Crew'})).toBe('Crew · private group');
    expect(draftLocationLabel({kind: 'channel', channelId: 'c', channelType: 'broadcast', channelName: 'News'})).toBe('News · broadcast');
    expect(draftLocationLabel({kind: 'channel', channelId: 'c', channelType: 'dm', channelName: '@bob'})).toBe('@bob · DM');
  });
});

describe('inProgressDraftId', () => {
  it('is stable per location so the editor restores unsaved text on reopen (No.7)', () => {
    expect(inProgressDraftId()).toBe('inprogress:feed');
    expect(inProgressDraftId({kind: 'feed'})).toBe('inprogress:feed');
    const loc = {kind: 'channel', channelId: 'c1', channelType: 'public', channelName: '#g'} as const;
    expect(inProgressDraftId(loc)).toBe('inprogress:public:c1');
    expect(inProgressDraftId(loc)).toBe(inProgressDraftId(loc));
  });
});
