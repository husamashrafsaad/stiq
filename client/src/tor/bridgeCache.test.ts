import {InMemorySecureStorage} from '../keys/keystore';
import {
  loadCachedBridges,
  saveCachedBridges,
  clearCachedBridges,
} from './bridgeCache';

const BRIDGES = ['webtunnel 1.2.3.4:443 AA...'];

describe('bridgeCache', () => {
  it('returns null when nothing is cached', async () => {
    const storage = new InMemorySecureStorage();
    expect(await loadCachedBridges(storage)).toBeNull();
  });

  it('round-trips a saved bridge set', async () => {
    const storage = new InMemorySecureStorage();
    await saveCachedBridges(storage, 'webtunnel', BRIDGES);
    const loaded = await loadCachedBridges(storage);
    expect(loaded).not.toBeNull();
    expect(loaded!.transport).toBe('webtunnel');
    expect(loaded!.bridgeLines).toEqual(BRIDGES);
    expect(loaded!.savedAt).toBeGreaterThan(0);
  });

  it('returns null after clearCachedBridges', async () => {
    const storage = new InMemorySecureStorage();
    await saveCachedBridges(storage, 'obfs4', BRIDGES);
    await clearCachedBridges(storage);
    expect(await loadCachedBridges(storage)).toBeNull();
  });

  it('returns null when the cache is older than 14 days', async () => {
    const storage = new InMemorySecureStorage();
    const stale = Date.now() - 15 * 24 * 60 * 60 * 1000;
    const payload = {transport: 'obfs4', bridgeLines: BRIDGES, savedAt: stale};
    await storage.setItem('stiq.tor.bridges', JSON.stringify(payload));
    expect(await loadCachedBridges(storage)).toBeNull();
  });

  it('returns null when the stored JSON is corrupt', async () => {
    const storage = new InMemorySecureStorage();
    await storage.setItem('stiq.tor.bridges', 'not-json{{{');
    expect(await loadCachedBridges(storage)).toBeNull();
  });

  it('returns null when bridgeLines is empty in stored data', async () => {
    const storage = new InMemorySecureStorage();
    const payload = {transport: 'obfs4', bridgeLines: [], savedAt: Date.now()};
    await storage.setItem('stiq.tor.bridges', JSON.stringify(payload));
    expect(await loadCachedBridges(storage)).toBeNull();
  });

  it('does not save when bridgeLines is empty', async () => {
    const storage = new InMemorySecureStorage();
    await saveCachedBridges(storage, 'webtunnel', []);
    expect(await loadCachedBridges(storage)).toBeNull();
  });

  it('overwrites a previous cache with a new save', async () => {
    const storage = new InMemorySecureStorage();
    await saveCachedBridges(storage, 'obfs4', ['obfs4-bridge']);
    await saveCachedBridges(storage, 'webtunnel', BRIDGES);
    const loaded = await loadCachedBridges(storage);
    expect(loaded!.transport).toBe('webtunnel');
    expect(loaded!.bridgeLines).toEqual(BRIDGES);
  });
});
