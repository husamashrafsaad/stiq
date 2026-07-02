import {InMemorySecureStorage} from '../keys/keystore';
import {
  BROWSER_WINDOW_MS,
  BrowserSessionStore,
  getLastUsedAt,
  noteBrowserOpen,
  resetBrowserWindow,
  setLastUsedAtRuntime,
  shouldRollover,
} from './browserSession';

describe('shouldRollover', () => {
  it('rolls over on a fresh window and once the gap exceeds the window', () => {
    expect(shouldRollover(0, 1000)).toBe(true); // never opened
    expect(shouldRollover(1000, 1000 + BROWSER_WINDOW_MS + 1)).toBe(true); // lapsed
    expect(shouldRollover(1000, 1000 + BROWSER_WINDOW_MS)).toBe(false); // exactly at edge (not >)
    expect(shouldRollover(1000, 1000 + 60_000)).toBe(false); // well within the window
  });
});

describe('browser memory window', () => {
  beforeEach(() => setLastUsedAtRuntime(0));

  it('rolls over the first open but not a follow-up within the window', async () => {
    const store = new BrowserSessionStore(new InMemorySecureStorage());
    await store.load(); // lastUsedAt = 0 (nothing persisted)
    const t0 = 1_000_000;
    expect(noteBrowserOpen(t0).rollover).toBe(true); // first ever
    expect(getLastUsedAt()).toBe(t0);
    expect(noteBrowserOpen(t0 + 5 * 60_000).rollover).toBe(false); // 5 min later — same window
    expect(noteBrowserOpen(t0 + 5 * 60_000 + BROWSER_WINDOW_MS + 1).rollover).toBe(true); // lapsed
  });

  it('resetBrowserWindow starts a fresh window', () => {
    const t = 2_000_000;
    resetBrowserWindow(t);
    expect(noteBrowserOpen(t + 60_000).rollover).toBe(false);
  });

  it('persists lastUsedAt across a reload (relaunch)', async () => {
    const storage = new InMemorySecureStorage();
    const store = new BrowserSessionStore(storage);
    await store.load();
    noteBrowserOpen(5_000_000);

    setLastUsedAtRuntime(0); // simulate a process restart losing in-memory state
    const store2 = new BrowserSessionStore(storage);
    await store2.load();
    expect(getLastUsedAt()).toBe(5_000_000);
  });
});
