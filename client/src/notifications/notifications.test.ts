/**
 * Notifications mute persistence — muteSource/unmuteSource/toggleMute + AsyncStorage revert-on-
 * failure (B15). AsyncStorage is mocked as a shared in-memory mockStore (the same pattern the
 * dm/channels suites use), with a `failNext` switch so a single setItem can be made to reject.
 */

// Shared in-memory mockStore + failure switch, declared with `var` so they survive the jest.mock hoist.
// (names prefixed with `mock` are the one exception jest allows inside a mock factory.)
// eslint-disable-next-line no-var
var mockStore: Record<string, string> = {};
// eslint-disable-next-line no-var
var mockFailNextWrite = false;

jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: (k: string) => Promise.resolve(mockStore[k] ?? null),
  setItem: (k: string, v: string) => {
    if (mockFailNextWrite) {
      mockFailNextWrite = false;
      return Promise.reject(new Error('disk full'));
    }
    mockStore[k] = v;
    return Promise.resolve();
  },
  removeItem: (k: string) => {
    delete mockStore[k];
    return Promise.resolve();
  },
}));

const MUTE_KEY = 'stiq.notif.muted';

describe('notifications mute persistence', () => {
  beforeEach(() => {
    mockStore = {};
    mockFailNextWrite = false;
    jest.resetModules();
  });

  it('mutes and unmutes a source, persisting the set as a JSON array', async () => {
    const notif = require('./notifications');
    expect(await notif.isSourceMuted('ch:1')).toBe(false);

    await notif.muteSource('ch:1');
    expect(await notif.isSourceMuted('ch:1')).toBe(true);
    expect(JSON.parse(mockStore[MUTE_KEY] as string)).toEqual(['ch:1']);

    await notif.unmuteSource('ch:1');
    expect(await notif.isSourceMuted('ch:1')).toBe(false);
    expect(JSON.parse(mockStore[MUTE_KEY] as string)).toEqual([]);
  });

  it('toggleMute flips and returns the new state', async () => {
    const notif = require('./notifications');
    expect(await notif.toggleMute('ch:2')).toBe(true);
    expect(await notif.isSourceMuted('ch:2')).toBe(true);
    expect(await notif.toggleMute('ch:2')).toBe(false);
    expect(await notif.isSourceMuted('ch:2')).toBe(false);
  });

  it('muteSource reverts the in-memory mutation and rethrows on a failed write', async () => {
    const notif = require('./notifications');
    expect(await notif.isSourceMuted('ch:3')).toBe(false);

    mockFailNextWrite = true;
    await expect(notif.muteSource('ch:3')).rejects.toThrow('disk full');

    // Reverted: the source must NOT read as muted after the failed write.
    expect(await notif.isSourceMuted('ch:3')).toBe(false);
  });

  it('unmuteSource reverts the in-memory mutation and rethrows on a failed write', async () => {
    const notif = require('./notifications');
    await notif.muteSource('ch:4');
    expect(await notif.isSourceMuted('ch:4')).toBe(true);

    mockFailNextWrite = true;
    await expect(notif.unmuteSource('ch:4')).rejects.toThrow('disk full');

    // Reverted: the source must still read as muted after the failed write.
    expect(await notif.isSourceMuted('ch:4')).toBe(true);
  });

  it('toggleMute propagates a write failure instead of silently succeeding', async () => {
    const notif = require('./notifications');
    mockFailNextWrite = true;
    await expect(notif.toggleMute('ch:5')).rejects.toThrow('disk full');
    expect(await notif.isSourceMuted('ch:5')).toBe(false);
  });
});
