/**
 * NotificationsScreen — the notification center.
 *
 * Two panes:
 *   'list'     (default) — the live-derived list (`items`, already filtered by isNotifAllowed and
 *              sorted desc by the caller's snapshot, but re-sorted here defensively). Tap a row to
 *              navigate via onSelect(target) — the caller closes the modal and routes.
 *   'settings' (via the gear button) — a prefs editor. Every toggle commits immediately (both to
 *              a local draft, so the UI reflects it instantly, and via onSetPrefs so the caller
 *              persists it) rather than requiring a separate "Save" step.
 *
 * ALWAYS-MOUNT: the <Modal> is unconditionally in the tree; `visible` toggles it. Never
 * conditionally render the Modal itself — RN 0.76 Android has a mount-to-show bug.
 *
 * Never renders a raw npub: DM override rows use getDisplayName, falling back to a short
 * (truncated) label — never the full identity string.
 */
import React, {useEffect, useState} from 'react';
import {Modal, Pressable, ScrollView, StyleSheet, Switch, Text, View} from 'react-native';
import {colors, radius, space, type as typeScale, weight, type Palette} from '../ui/theme';
import {relTimeAgo} from '../ui/relTime';
import {safeNpubEncode, shortenNpub} from '../util/npub';
import type {Channel} from '../channels/channels';
import type {NavTarget, NotifItem} from './notifications';
import {DEFAULT_PREFS, type NotificationPrefs, type PostType} from './prefs';

export interface NotificationsScreenProps {
  visible: boolean;
  onClose: () => void;
  /** Snapshot taken on open (onGetNotifications()). */
  items: NotifItem[];
  prefs: NotificationPrefs;
  onSetPrefs: (next: NotificationPrefs) => void;
  onSelect: (target: NavTarget) => void;
  /** For per-channel + per-type + joined/accessible rows in the settings pane. */
  channels: Channel[];
  subscribedChannelIds: string[];
  /** Known DM peers — drives the per-user override rows. */
  inboxPeers?: string[];
  getDisplayName?: (pubkey: string) => string | undefined;
}

type Pane = 'list' | 'settings';

const POST_TYPE_LABEL: Record<PostType, string> = {
  note: 'Notes',
  article: 'Articles',
  picture: 'Pictures',
  voice: 'Voice',
  poll: 'Polls',
};

export function NotificationsScreen({
  visible,
  onClose,
  items,
  prefs,
  onSetPrefs,
  onSelect,
  channels,
  subscribedChannelIds,
  inboxPeers,
  getDisplayName,
}: NotificationsScreenProps): React.JSX.Element {
  const c: Palette = colors;
  const [pane, setPane] = useState<Pane>('list');
  const [draft, setDraft] = useState<NotificationPrefs>(prefs ?? DEFAULT_PREFS);

  // Reset to the list pane and reseed the draft from the latest persisted prefs each time the
  // modal opens — mirrors the open-time seed pattern used across the app's other settings sheets.
  useEffect(() => {
    if (!visible) return;
    setPane('list');
    setDraft(prefs ?? DEFAULT_PREFS);
    // Only re-seed on the visible transition, not on every parent re-render (prefs identity churns
    // whenever the runtime emits) — same rationale as SettingsScreen's cbs-ref seed effects.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  const commit = (next: NotificationPrefs): void => {
    setDraft(next);
    onSetPrefs(next);
  };

  const nameFor = (peer: string): string => {
    const known = getDisplayName?.(peer);
    if (known && known.trim()) return known;
    // Never the raw npub — a shortened, truncated form only.
    return shortenNpub(safeNpubEncode(peer), {lead: 10, tail: 4});
  };

  const sortedItems = [...items].sort((a, b) => b.ts - a.ts);

  const joinedChannels = channels.filter(ch => subscribedChannelIds.includes(ch.id));
  const accessibleChannels = channels.filter(ch => !subscribedChannelIds.includes(ch.id));

  const dmOverrideFor = (peer: string): 'always' | 'never' | undefined => draft.dms.overrides[peer];

  /** Cycles a DM peer's override: default -> always -> never -> default. */
  const cycleDmOverride = (peer: string): void => {
    const cur = dmOverrideFor(peer);
    const next: 'always' | 'never' | undefined =
      cur === undefined ? 'always' : cur === 'always' ? 'never' : undefined;
    const overrides = {...draft.dms.overrides};
    if (next === undefined) delete overrides[peer];
    else overrides[peer] = next;
    commit({...draft, dms: {...draft.dms, overrides}});
  };

  const togglePerChannel = (id: string): void => {
    const cur = draft.channels.perChannel[id] ?? true;
    commit({
      ...draft,
      channels: {...draft.channels, perChannel: {...draft.channels.perChannel, [id]: !cur}},
    });
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={[s.page, {backgroundColor: c.bg}]}>
        <View style={[s.header, {borderBottomColor: c.border}]}>
          <Pressable
            onPress={() => (pane === 'settings' ? setPane('list') : onClose())}
            hitSlop={10}
            style={s.headerBtn}>
            <Text style={[s.backText, {color: c.accent}]}>‹</Text>
          </Pressable>
          <Text style={[s.title, {color: c.textPrimary}]} numberOfLines={1}>
            {pane === 'settings' ? 'Notification settings' : 'Notifications'}
          </Text>
          {pane === 'list' ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Notification settings"
              onPress={() => setPane('settings')}
              hitSlop={10}
              style={s.headerBtn}>
              <Text style={[s.gearText, {color: c.textPrimary}]}>⚙</Text>
            </Pressable>
          ) : (
            <View style={s.headerBtn} />
          )}
        </View>

        {pane === 'list' ? (
          sortedItems.length === 0 ? (
            <View style={s.empty}>
              <Text style={[s.emptyText, {color: c.textSecondary}]}>No notifications yet.</Text>
            </View>
          ) : (
            <ScrollView showsVerticalScrollIndicator={false} style={s.scroll}>
              {sortedItems.map(item => (
                <Pressable
                  key={item.id}
                  style={[s.row, {borderBottomColor: c.border}]}
                  onPress={() => onSelect(item.target)}
                  android_ripple={{color: '#ffffff10'}}>
                  <View style={s.rowBody}>
                    <Text style={[s.rowTitle, {color: c.textPrimary}]} numberOfLines={2}>
                      {item.title}
                    </Text>
                  </View>
                  <Text style={[s.rowTime, {color: c.textMuted}]}>{relTimeAgo(item.ts)}</Text>
                </Pressable>
              ))}
              <View style={s.bottomPad} />
            </ScrollView>
          )
        ) : (
          <ScrollView showsVerticalScrollIndicator={false} style={s.scroll}>
            {/* General */}
            <SectionHeader label="GENERAL" color={c.textMuted} />
            <ToggleRow
              label="Hide names on lockscreen"
              sub="Show generic titles like “New message” instead of a name"
              value={draft.hideNamesOnLockscreen}
              onValueChange={v => commit({...draft, hideNamesOnLockscreen: v})}
              c={c}
            />

            {/* Direct messages */}
            <SectionHeader label="DIRECT MESSAGES" color={c.textMuted} />
            <ToggleRow
              label="Message notifications"
              value={draft.dms.enabled}
              onValueChange={v => commit({...draft, dms: {...draft.dms, enabled: v}})}
              c={c}
            />
            {(inboxPeers ?? []).length > 0 && (
              <Text style={[s.subLabel, {color: c.textMuted}]}>PER-PERSON</Text>
            )}
            {(inboxPeers ?? []).map(peer => {
              const override = dmOverrideFor(peer);
              return (
                <Pressable
                  key={peer}
                  style={[s.row, {borderBottomColor: c.border}]}
                  onPress={() => cycleDmOverride(peer)}
                  android_ripple={{color: '#ffffff10'}}>
                  <View style={s.rowBody}>
                    <Text style={[s.rowLabel, {color: c.textPrimary}]} numberOfLines={1}>
                      {nameFor(peer)}
                    </Text>
                  </View>
                  <View style={[s.chip, {borderColor: chipColor(override, c)}]}>
                    <Text style={[s.chipText, {color: chipColor(override, c)}]}>
                      {override === 'always' ? 'Always' : override === 'never' ? 'Never' : 'Default'}
                    </Text>
                  </View>
                </Pressable>
              );
            })}

            {/* Channels */}
            <SectionHeader label="CHANNELS" color={c.textMuted} />
            <ToggleRow
              label="Channel notifications"
              value={draft.channels.enabled}
              onValueChange={v => commit({...draft, channels: {...draft.channels, enabled: v}})}
              c={c}
            />
            <ToggleRow
              label="Channels"
              sub="NIP-53 live activities"
              value={draft.channels.byType.channel}
              onValueChange={v =>
                commit({...draft, channels: {...draft.channels, byType: {...draft.channels.byType, channel: v}}})
              }
              c={c}
            />
            <ToggleRow
              label="Groups"
              sub="NIP-29 relay groups"
              value={draft.channels.byType.group}
              onValueChange={v =>
                commit({...draft, channels: {...draft.channels, byType: {...draft.channels.byType, group: v}}})
              }
              c={c}
            />
            <ToggleRow
              label="Broadcasts"
              value={draft.channels.byType.broadcast}
              onValueChange={v =>
                commit({...draft, channels: {...draft.channels, byType: {...draft.channels.byType, broadcast: v}}})
              }
              c={c}
            />

            {joinedChannels.length > 0 && (
              <>
                <Text style={[s.subLabel, {color: c.textMuted}]}>JOINED</Text>
                {joinedChannels.map(ch => (
                  <ToggleRow
                    key={ch.id}
                    label={ch.name}
                    value={draft.channels.perChannel[ch.id] ?? true}
                    onValueChange={() => togglePerChannel(ch.id)}
                    c={c}
                  />
                ))}
              </>
            )}
            {accessibleChannels.length > 0 && (
              <>
                <Text style={[s.subLabel, {color: c.textMuted}]}>OTHER</Text>
                {accessibleChannels.map(ch => (
                  <ToggleRow
                    key={ch.id}
                    label={ch.name}
                    value={draft.channels.perChannel[ch.id] ?? true}
                    onValueChange={() => togglePerChannel(ch.id)}
                    c={c}
                  />
                ))}
              </>
            )}

            {/* Post types */}
            <SectionHeader label="POST TYPES" color={c.textMuted} />
            {(Object.keys(POST_TYPE_LABEL) as PostType[]).map(pt => (
              <ToggleRow
                key={pt}
                label={POST_TYPE_LABEL[pt]}
                value={draft.postTypes[pt]}
                onValueChange={v => commit({...draft, postTypes: {...draft.postTypes, [pt]: v}})}
                c={c}
              />
            ))}

            {/* Replies */}
            <SectionHeader label="REPLIES" color={c.textMuted} />
            <ToggleRow
              label="Reply notifications"
              sub="When someone replies to your post"
              value={draft.replies}
              onValueChange={v => commit({...draft, replies: v})}
              c={c}
            />

            <View style={s.bottomPad} />
          </ScrollView>
        )}
      </View>
    </Modal>
  );
}

function chipColor(v: 'always' | 'never' | undefined, c: Palette): string {
  if (v === 'always') return c.success;
  if (v === 'never') return c.danger;
  return c.textSecondary;
}

function SectionHeader({label, color}: {label: string; color: string}): React.JSX.Element {
  return <Text style={[s.sectionLabel, {color}]}>{label}</Text>;
}

function ToggleRow({
  label,
  sub,
  value,
  onValueChange,
  c,
}: {
  label: string;
  sub?: string;
  value: boolean;
  onValueChange: (v: boolean) => void;
  c: Palette;
}): React.JSX.Element {
  return (
    <View style={[s.row, {borderBottomColor: c.border}]}>
      <View style={s.rowBody}>
        <Text style={[s.rowLabel, {color: c.textPrimary}]} numberOfLines={1}>{label}</Text>
        {sub ? <Text style={[s.rowSub, {color: c.textSecondary}]}>{sub}</Text> : null}
      </View>
      <Switch
        value={value}
        onValueChange={onValueChange}
        trackColor={{false: c.border, true: c.accent}}
        thumbColor={c.onAccent}
      />
    </View>
  );
}

const s = StyleSheet.create({
  page: {flex: 1},
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: space.lg,
    paddingTop: space.xl,
    paddingBottom: space.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerBtn: {minWidth: 40, alignItems: 'center'},
  backText: {fontSize: 22, fontWeight: weight.regular},
  gearText: {fontSize: 19},
  title: {fontSize: 17, fontWeight: weight.bold, flex: 1, textAlign: 'center'},
  scroll: {flex: 1},

  empty: {flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xl},
  emptyText: {fontSize: typeScale.body},

  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.lg,
    paddingVertical: 13,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: space.md,
  },
  rowBody: {flex: 1},
  rowTitle: {fontSize: typeScale.body, lineHeight: 21},
  rowTime: {fontSize: typeScale.caption},
  rowLabel: {fontSize: typeScale.body},
  rowSub: {fontSize: typeScale.caption, marginTop: 2},

  chip: {borderWidth: 1, borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: 5},
  chipText: {fontSize: typeScale.caption, fontWeight: weight.semibold},

  sectionLabel: {
    fontSize: 11,
    fontWeight: weight.bold,
    letterSpacing: 0.8,
    textTransform: 'uppercase',
    paddingHorizontal: space.lg,
    paddingTop: 20,
    paddingBottom: 6,
  },
  subLabel: {
    fontSize: 11,
    fontWeight: weight.semibold,
    letterSpacing: 0.6,
    textTransform: 'uppercase',
    paddingHorizontal: space.lg,
    paddingTop: space.md,
    paddingBottom: 4,
  },

  bottomPad: {height: 32},
});
