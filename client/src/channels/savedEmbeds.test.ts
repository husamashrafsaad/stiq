import {
  ensureSavedEmbedsLoaded,
  listSavedEmbeds,
  saveEmbed,
  removeEmbed,
  isEmbedSaved,
} from './savedEmbeds';

// In-memory AsyncStorage mock (the module persists JSON under one key), with a `mockFailNextWrite`
// switch (names prefixed with `mock` are the one out-of-scope reference jest allows in a factory)
// so a single test can make one setItem reject and assert the in-memory list reverts.
// eslint-disable-next-line no-var
var mockFailNextWrite = false;
jest.mock('@react-native-async-storage/async-storage', () => {
  let store: Record<string, string> = {};
  return {
    getItem: (k: string) => Promise.resolve(store[k] ?? null),
    setItem: (k: string, v: string) => {
      if (mockFailNextWrite) {
        mockFailNextWrite = false;
        return Promise.reject(new Error('disk full'));
      }
      store[k] = v;
      return Promise.resolve();
    },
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

  it('reverts the added item and rethrows when the write fails (B15)', async () => {
    mockFailNextWrite = true;
    await expect(saveEmbed({id: 'z', pubkey: 'pz', kind: 1}, 500)).rejects.toThrow('disk full');
    expect(isEmbedSaved('z')).toBe(false);
    expect(listSavedEmbeds().map(e => e.id)).toEqual(['b']); // unchanged
  });

  it('reverts the removed item and rethrows when the write fails (B15)', async () => {
    // 'b' is still present from the earlier "removes a saved reference" test.
    mockFailNextWrite = true;
    await expect(removeEmbed('b')).rejects.toThrow('disk full');
    expect(isEmbedSaved('b')).toBe(true);
    expect(listSavedEmbeds().map(e => e.id)).toEqual(['b']); // unchanged
  });
});

describe('savedEmbedLabel', () => {
  it('delegates to referencedLabel: REFERENCED COMMENT for kind-1111, else REFERENCED POST', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const {savedEmbedLabel} = require('./savedEmbeds');
    expect(savedEmbedLabel({kind: 1111})).toBe('REFERENCED COMMENT');
    expect(savedEmbedLabel({kind: 1})).toBe('REFERENCED POST');
    expect(savedEmbedLabel({})).toBe('REFERENCED POST');
  });
});
