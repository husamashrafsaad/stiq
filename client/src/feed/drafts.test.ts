import {DraftStore, newDraftId} from './drafts';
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
});
