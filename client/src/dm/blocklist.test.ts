/**
 * Local DM blocklist — block/unblock/isBlocked + AsyncStorage persistence round-trip.
 *
 * AsyncStorage is mocked as a shared in-memory mockStore (the same pattern the other dm/channels
 * suites use). The mockStore persists across jest.resetModules() so a freshly-required module instance
 * re-hydrates from what the first instance wrote — proving the round-trip.
 */

// Shared in-memory mockStore, declared with `var` so it survives the jest.mock hoist.
// eslint-disable-next-line no-var
var mockStore: Record<string, string> = {};

jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: (k: string) => Promise.resolve(mockStore[k] ?? null),
  setItem: (k: string, v: string) => {
    mockStore[k] = v;
    return Promise.resolve();
  },
  removeItem: (k: string) => {
    delete mockStore[k];
    return Promise.resolve();
  },
}));

const KEY = 'stiq_dm_blocklist';

describe('blocklist block/unblock/isBlocked', () => {
  beforeEach(() => {
    mockStore = {};
    jest.resetModules();
  });

  it('blocks, reports membership, and unblocks idempotently', async () => {
    const bl = require('./blocklist');
    await bl.loadBlocklist();

    expect(bl.isBlocked('peerA')).toBe(false);

    await bl.blockPeer('peerA');
    expect(bl.isBlocked('peerA')).toBe(true);
    expect(bl.getBlocked()).toEqual(['peerA']);

    // Re-blocking is a no-op (idempotent, no duplicate).
    await bl.blockPeer('peerA');
    expect(bl.getBlocked()).toEqual(['peerA']);

    await bl.unblockPeer('peerA');
    expect(bl.isBlocked('peerA')).toBe(false);
    expect(bl.getBlocked()).toEqual([]);

    // Unblocking a non-blocked peer is a no-op.
    await bl.unblockPeer('peerA');
    expect(bl.getBlocked()).toEqual([]);
  });

  it('notifies subscribers on change and stops after unsubscribe', async () => {
    const bl = require('./blocklist');
    await bl.loadBlocklist();

    let calls = 0;
    const unsubscribe = bl.subscribe(() => {
      calls += 1;
    });

    await bl.blockPeer('peerB');
    await bl.unblockPeer('peerB');
    expect(calls).toBe(2);

    unsubscribe();
    await bl.blockPeer('peerC');
    expect(calls).toBe(2); // no further notifications after unsubscribe
  });

  it('persists the block set to AsyncStorage as a JSON array', async () => {
    const bl = require('./blocklist');
    await bl.loadBlocklist();

    await bl.blockPeer('peerA');
    await bl.blockPeer('peerB');

    expect(JSON.parse(mockStore[KEY] as string)).toEqual(['peerA', 'peerB']);
  });
});

describe('blocklist persistence round-trip', () => {
  it('re-hydrates a fresh module instance from what a prior instance persisted', async () => {
    mockStore = {};
    jest.resetModules();
    {
      const bl = require('./blocklist');
      await bl.loadBlocklist();
      await bl.blockPeer('peerX');
      await bl.blockPeer('peerY');
    }

    // Fresh module instance — its in-memory Set starts empty and must reload from storage.
    jest.resetModules();
    const bl2 = require('./blocklist');
    await bl2.loadBlocklist();

    expect(bl2.isBlocked('peerX')).toBe(true);
    expect(bl2.isBlocked('peerY')).toBe(true);
    expect(bl2.getBlocked().sort()).toEqual(['peerX', 'peerY']);
  });
});
