import {
  ensureSavedEmbedsLoaded,
  listSavedEmbeds,
  saveEmbed,
  removeEmbed,
  isEmbedSaved,
} from './savedEmbeds';

// In-memory AsyncStorage mock (the module persists JSON under one key).
jest.mock('@react-native-async-storage/async-storage', () => {
  let store: Record<string, string> = {};
  return {
    getItem: (k: string) => Promise.resolve(store[k] ?? null),
    setItem: (k: string, v: string) => { store[k] = v; return Promise.resolve(); },
    removeItem: (k: string) => { delete store[k]; return Promise.resolve(); },
  };
});

describe('savedEmbeds', () => {
  it('saves newest-first, dedupes by id, and tracks membership', async () => {
    await ensureSavedEmbedsLoaded();
    expect(await saveEmbed({id: 'a', pubkey: 'pa', kind: 1311}, 100)).toBe(true);
    expect(await saveEmbed({id: 'b', pubkey: 'pb', kind: 1111}, 200)).toBe(true);
    expect(await saveEmbed({id: 'a', pubkey: 'pa', kind: 1311}, 300)).toBe(false); // dup

    expect(listSavedEmbeds().map(e => e.id)).toEqual(['b', 'a']); // newest first
    expect(isEmbedSaved('a')).toBe(true);
    expect(isEmbedSaved('zzz')).toBe(false);
  });

  it('removes a saved reference by id', async () => {
    await removeEmbed('a');
    expect(isEmbedSaved('a')).toBe(false);
    expect(listSavedEmbeds().map(e => e.id)).toEqual(['b']);
  });
});
