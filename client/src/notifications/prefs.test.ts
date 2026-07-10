/**
 * Notification prefs — isNotifAllowed / isNameHidden (pure decision logic) + getPrefs deep-merge
 * over a partial/stale persisted blob. AsyncStorage is mocked with the same shared in-memory
 * mockStore pattern as notifications.test.ts.
 */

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

import {DEFAULT_PREFS, isNameHidden, isNotifAllowed, type NotificationPrefs} from './prefs';

/** Build a full prefs object by overriding a few fields on top of DEFAULT_PREFS (deep enough for tests). */
function prefs(overrides: Partial<{
  dmsEnabled: boolean;
  dmOverrides: Record<string, 'always' | 'never'>;
  channelsEnabled: boolean;
  perChannel: Record<string, boolean>;
  byType: Partial<NotificationPrefs['channels']['byType']>;
  postTypes: Partial<NotificationPrefs['postTypes']>;
  replies: boolean;
  hideNames: boolean;
}> = {}): NotificationPrefs {
  return {
    dms: {
      enabled: overrides.dmsEnabled ?? DEFAULT_PREFS.dms.enabled,
      overrides: overrides.dmOverrides ?? {},
    },
    channels: {
      enabled: overrides.channelsEnabled ?? DEFAULT_PREFS.channels.enabled,
      perChannel: overrides.perChannel ?? {},
      byType: {...DEFAULT_PREFS.channels.byType, ...(overrides.byType ?? {})},
    },
    postTypes: {...DEFAULT_PREFS.postTypes, ...(overrides.postTypes ?? {})},
    replies: overrides.replies ?? DEFAULT_PREFS.replies,
    hideNamesOnLockscreen: overrides.hideNames ?? DEFAULT_PREFS.hideNamesOnLockscreen,
  };
}

describe('isNotifAllowed', () => {
  describe('dm', () => {
    it('allows by default (master on, no override)', () => {
      expect(isNotifAllowed(prefs(), {kind: 'dm', peer: 'alice'})).toBe(true);
    });

    it('blocks all DMs when master is off', () => {
      expect(isNotifAllowed(prefs({dmsEnabled: false}), {kind: 'dm', peer: 'alice'})).toBe(false);
    });

    it('per-user "always" overrides a master-off', () => {
      const p = prefs({dmsEnabled: false, dmOverrides: {alice: 'always'}});
      expect(isNotifAllowed(p, {kind: 'dm', peer: 'alice'})).toBe(true);
      // Unrelated peer still blocked by master-off.
      expect(isNotifAllowed(p, {kind: 'dm', peer: 'bob'})).toBe(false);
    });

    it('per-user "never" overrides a master-on (the "banned" case)', () => {
      const p = prefs({dmsEnabled: true, dmOverrides: {alice: 'never'}});
      expect(isNotifAllowed(p, {kind: 'dm', peer: 'alice'})).toBe(false);
      expect(isNotifAllowed(p, {kind: 'dm', peer: 'bob'})).toBe(true);
    });
  });

  describe('channel', () => {
    it('allows by default (master on, byType on, no per-channel entry, no postType)', () => {
      const d = {kind: 'channel', channelId: 'ch1', channelType: 'channel'} as const;
      expect(isNotifAllowed(prefs(), d)).toBe(true);
    });

    it('blocks everything when the channels master is off', () => {
      const d = {kind: 'channel', channelId: 'ch1', channelType: 'channel'} as const;
      expect(isNotifAllowed(prefs({channelsEnabled: false}), d)).toBe(false);
    });

    it('blocks a channel TYPE that is switched off', () => {
      const p = prefs({byType: {group: false}});
      expect(isNotifAllowed(p, {kind: 'channel', channelId: 'g1', channelType: 'group'})).toBe(false);
      // Other types unaffected.
      expect(isNotifAllowed(p, {kind: 'channel', channelId: 'c1', channelType: 'channel'})).toBe(true);
    });

    it('blocks a specific channel switched off via perChannel', () => {
      const p = prefs({perChannel: {ch1: false}});
      expect(isNotifAllowed(p, {kind: 'channel', channelId: 'ch1', channelType: 'channel'})).toBe(false);
      // A channel absent from perChannel defaults to allowed.
      expect(isNotifAllowed(p, {kind: 'channel', channelId: 'ch2', channelType: 'channel'})).toBe(true);
    });

    it('an explicit perChannel:true does not get overridden by anything else', () => {
      const p = prefs({perChannel: {ch1: true}});
      expect(isNotifAllowed(p, {kind: 'channel', channelId: 'ch1', channelType: 'channel'})).toBe(true);
    });

    it('gates on postType when the channel post carries one (broadcast-of-a-post-type)', () => {
      const p = prefs({postTypes: {picture: false}});
      expect(
        isNotifAllowed(p, {kind: 'channel', channelId: 'ch1', channelType: 'channel', postType: 'picture'}),
      ).toBe(false);
      expect(
        isNotifAllowed(p, {kind: 'channel', channelId: 'ch1', channelType: 'channel', postType: 'note'}),
      ).toBe(true);
      // No postType (plain live-chat message) is never gated by postTypes.
      expect(isNotifAllowed(p, {kind: 'channel', channelId: 'ch1', channelType: 'channel'})).toBe(true);
    });
  });

  describe('reply', () => {
    it('allows by default', () => {
      expect(isNotifAllowed(prefs(), {kind: 'reply'})).toBe(true);
    });

    it('blocks all replies when the replies switch is off', () => {
      expect(isNotifAllowed(prefs({replies: false}), {kind: 'reply'})).toBe(false);
    });

    it('gates on postType when the replied-to post carries one', () => {
      const p = prefs({postTypes: {article: false}});
      expect(isNotifAllowed(p, {kind: 'reply', postType: 'article'})).toBe(false);
      expect(isNotifAllowed(p, {kind: 'reply', postType: 'note'})).toBe(true);
      expect(isNotifAllowed(p, {kind: 'reply'})).toBe(true);
    });
  });

  describe('post (public-posts notification source)', () => {
    it('allows by default', () => {
      expect(isNotifAllowed(prefs(), {kind: 'post', postType: 'note'})).toBe(true);
      expect(isNotifAllowed(prefs(), {kind: 'post'})).toBe(true);
    });

    it('gates on the postTypes toggles', () => {
      const p = prefs({postTypes: {poll: false}});
      expect(isNotifAllowed(p, {kind: 'post', postType: 'poll'})).toBe(false);
      expect(isNotifAllowed(p, {kind: 'post', postType: 'note'})).toBe(true);
    });
  });
});

describe('isNameHidden', () => {
  it('follows hideNamesOnLockscreen for dm and reply', () => {
    expect(isNameHidden(prefs({hideNames: true}), 'dm')).toBe(true);
    expect(isNameHidden(prefs({hideNames: false}), 'dm')).toBe(false);
    expect(isNameHidden(prefs({hideNames: true}), 'reply')).toBe(true);
    expect(isNameHidden(prefs({hideNames: false}), 'reply')).toBe(false);
  });

  it('is always false for channel, regardless of the pref', () => {
    expect(isNameHidden(prefs({hideNames: true}), 'channel')).toBe(false);
    expect(isNameHidden(prefs({hideNames: false}), 'channel')).toBe(false);
  });
});

describe('getPrefs deep-merge over a partial persisted blob', () => {
  const PREFS_KEY = 'stiq.notif.prefs';

  beforeEach(() => {
    mockStore = {};
    jest.resetModules();
  });

  it('fills in missing top-level and nested keys from DEFAULT_PREFS', async () => {
    // Simulate an older build's persisted blob: only dms.enabled and one postType were ever saved,
    // everything else (channels, replies, hideNamesOnLockscreen, other postTypes) is absent.
    mockStore[PREFS_KEY] = JSON.stringify({
      dms: {enabled: false},
      postTypes: {picture: false},
    });

    const mod = require('./prefs');
    await mod.ensurePrefsLoaded();
    const merged = mod.getPrefs();

    expect(merged.dms.enabled).toBe(false);
    expect(merged.dms.overrides).toEqual({});
    expect(merged.channels).toEqual(mod.DEFAULT_PREFS.channels);
    expect(merged.postTypes.picture).toBe(false);
    expect(merged.postTypes.note).toBe(true); // untouched key defaults safely
    expect(merged.replies).toBe(true);
    expect(merged.hideNamesOnLockscreen).toBe(false);
  });

  it('loadPrefs/savePrefs round-trip through the mocked store and update the mirror', async () => {
    const mod = require('./prefs');
    const next = {
      ...mod.DEFAULT_PREFS,
      replies: false,
      dms: {enabled: false, overrides: {alice: 'never'}},
    };
    await mod.savePrefs(next);

    expect(mod.getPrefs().replies).toBe(false);
    expect(mod.getPrefs().dms.overrides).toEqual({alice: 'never'});
    expect(JSON.parse(mockStore[PREFS_KEY]!).replies).toBe(false);

    // A second module instance loads the same persisted value.
    jest.resetModules();
    const mod2 = require('./prefs');
    const loaded = await mod2.loadPrefs();
    expect(loaded.replies).toBe(false);
    expect(loaded.dms.overrides).toEqual({alice: 'never'});
  });

  it('defaults cleanly with nothing persisted at all', async () => {
    const mod = require('./prefs');
    const loaded = await mod.loadPrefs();
    expect(loaded).toEqual(mod.DEFAULT_PREFS);
  });
});
