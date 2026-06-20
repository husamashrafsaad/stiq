import {InMemorySecureStorage} from '../keys/keystore';
import {
  ensureCacheKey,
  createEncryptedEventStore,
  wipeEncryptedCache,
  CACHE_DB_KEY_ITEM,
} from './sqliteFactory';

describe('sqliteFactory key management', () => {
  it('mints a 256-bit hex key on first use and reuses it after', async () => {
    const storage = new InMemorySecureStorage();
    const first = await ensureCacheKey(storage);
    expect(first).toMatch(/^[0-9a-f]{64}$/); // 32 bytes hex
    const second = await ensureCacheKey(storage);
    expect(second).toBe(first); // stable across calls
    expect(await storage.getItem(CACHE_DB_KEY_ITEM)).toBe(first);
  });

  it('falls back to null when the native SQLite module is absent (jest)', async () => {
    const storage = new InMemorySecureStorage();
    // op-sqlite isn't linked under jest, so the factory degrades instead of throwing.
    await expect(createEncryptedEventStore(storage)).resolves.toBeNull();
  });

  it('drops the SQLCipher key on a duress wipe', async () => {
    const storage = new InMemorySecureStorage();
    await ensureCacheKey(storage);
    expect(await storage.getItem(CACHE_DB_KEY_ITEM)).not.toBeNull();
    await wipeEncryptedCache(storage);
    expect(await storage.getItem(CACHE_DB_KEY_ITEM)).toBeNull();
  });
});
