/**
 * Moderation Log (Phase D). A searchable, filterable timeline of every moderator action —
 * posts/comments/users hidden, and restores. Built from cached events by moderation/modlog.
 */
import React, {useMemo, useState} from 'react';
import {FlatList, Pressable, StyleSheet, Text, TextInput, View} from 'react-native';
import {
  filterModLog,
  moderatorsInLog,
  type ModLogEntry,
  type ModLogFilter,
  type ModAction,
  type ModTargetType,
} from '../../moderation/modlog';
import {nip19} from 'nostr-tools';
import {colors, space, radius, type as typeScale, weight} from '../../ui/theme';

function npubFor(pubkeyOrNpub: string): string {
  if (pubkeyOrNpub.startsWith('npub')) return pubkeyOrNpub;
  try {
    return nip19.npubEncode(pubkeyOrNpub);
  } catch {
    return pubkeyOrNpub;
  }
}

export interface ModLogScreenProps {
  entries: ModLogEntry[];
  isModerator?: boolean;
  onRestore?: (targetId: string, targetType: ModTargetType, authorPubkey?: string) => void;
}

function shortNpub(npub: string): string {
  return npub.length > 16 ? `${npub.slice(0, 12)}…${npub.slice(-4)}` : npub;
}

function when(ts: number): string {
  return new Date(ts * 1000).toLocaleString();
}

function actionMeta(
  action: ModAction,
  targetType: ModTargetType,
): {icon: string; label: string; tint: string; tintBg: string} {
  if (action === 'restore') {
    return targetType === 'user'
      ? {icon: '↩️', label: 'Unhidden', tint: colors.success, tintBg: colors.successBg}
      : {icon: '↩️', label: 'Restored', tint: colors.success, tintBg: colors.successBg};
  }
  return targetType === 'user'
    ? {icon: '⛔', label: 'Removed', tint: colors.danger, tintBg: colors.dangerBg}
    : {icon: '🚫', label: 'Hidden', tint: colors.danger, tintBg: colors.dangerBg};
}

type ActionFilter = ModAction | 'all';
type TargetFilter = ModTargetType | 'all';

const ACTIONS: {key: ActionFilter; label: string}[] = [
  {key: 'all', label: 'All'},
  {key: 'hide', label: 'Hidden'},
  {key: 'restore', label: 'Restored'},
];
const TARGETS: {key: TargetFilter; label: string}[] = [
  {key: 'all', label: 'All'},
  {key: 'post', label: 'Posts'},
  {key: 'comment', label: 'Comments'},
  {key: 'user', label: 'Users'},
];

function Chip({
  label,
  active,
  onPress,
}: {
  label: string;
  active: boolean;
  onPress: () => void;
}): React.JSX.Element {
  return (
    <Pressable onPress={onPress} style={[s.chip, active && s.chipActive]}>
      <Text style={[s.chipText, active && s.chipTextActive]}>{label}</Text>
    </Pressable>
  );
}

export function ModLogScreen({entries, isModerator, onRestore}: ModLogScreenProps): React.JSX.Element {
  const [search, setSearch] = useState('');
  const [action, setAction] = useState<ActionFilter>('all');
  const [target, setTarget] = useState<TargetFilter>('all');
  const [moderator, setModerator] = useState<string | 'all'>('all');

  const moderators = useMemo(() => moderatorsInLog(entries), [entries]);

  const filtered = useMemo(() => {
    const f: ModLogFilter = {search};
    if (action !== 'all') f.action = action;
    if (target !== 'all') f.targetType = target;
    if (moderator !== 'all') f.moderatorPubkey = moderator;
    return filterModLog(entries, f);
  }, [entries, search, action, target, moderator]);

  return (
    <View style={s.root}>
      <View style={s.logHeaderRow}>
        <Text style={s.logHeader}>MODERATION LOG</Text>
        <Text style={s.logHeaderCount}>· {entries.length}</Text>
        <View style={s.logHeaderRule} />
      </View>
      <View style={s.searchWrap}>
        <Text style={s.searchIcon}>🔍</Text>
        <TextInput
          style={s.search}
          placeholder="Search actions, keys, reasons…"
          placeholderTextColor={colors.textMuted}
          value={search}
          onChangeText={setSearch}
          autoCapitalize="none"
          autoCorrect={false}
        />
      </View>
      <View style={s.filterRow}>
        {ACTIONS.map(a => (
          <Chip key={a.key} label={a.label} active={action === a.key} onPress={() => setAction(a.key)} />
        ))}
      </View>
      <View style={s.filterRow}>
        {TARGETS.map(t => (
          <Chip key={t.key} label={t.label} active={target === t.key} onPress={() => setTarget(t.key)} />
        ))}
      </View>
      {moderators.length > 1 && (
        <View style={s.filterRow}>
          <Chip label="All mods" active={moderator === 'all'} onPress={() => setModerator('all')} />
          {moderators.map(m => (
            <Chip
              key={m.pubkey}
              label={shortNpub(m.npub)}
              active={moderator === m.pubkey}
              onPress={() => setModerator(m.pubkey)}
            />
          ))}
        </View>
      )}

      {filtered.length === 0 ? (
        <View style={s.empty}>
          <Text style={s.emptyText}>
            {entries.length === 0 ? 'Nothing has been moderated.' : 'No actions match your filters.'}
          </Text>
        </View>
      ) : (
        <FlatList
          data={filtered}
          keyExtractor={e => e.key}
          contentContainerStyle={s.list}
          removeClippedSubviews
          maxToRenderPerBatch={8}
          windowSize={9}
          initialNumToRender={10}
          renderItem={({item}) => {
            const meta = actionMeta(item.action, item.targetType);
            const targetText =
              item.targetType === 'user'
                ? shortNpub(npubFor(item.targetAuthorPubkey ?? item.target))
                : item.targetContent ?? `a ${item.targetType}`;
            const metaBits = [shortNpub(item.moderatorNpub)];
            if (item.reason) metaBits.push(item.reason);
            metaBits.push(when(item.timestamp));
            return (
              <View style={s.card}>
                <View style={[s.iconTile, {backgroundColor: meta.tintBg}]}>
                  <Text style={s.iconText}>{meta.icon}</Text>
                </View>
                <View style={s.cardBody}>
                  <View style={s.actionBadgeRow}>
                    <View style={[s.actionBadge, {backgroundColor: meta.tintBg}]}>
                      <Text style={[s.actionBadgeText, {color: meta.tint}]}>{meta.label}</Text>
                    </View>
                    <Text style={s.targetTypeLabel}>{item.targetType}</Text>
                  </View>
                  <Text style={s.targetText} numberOfLines={3}>{targetText}</Text>
                  <View style={s.cardFooter}>
                    <Text style={s.metaLine} numberOfLines={1}>{metaBits.join('  ·  ')}</Text>
                    {isModerator && onRestore && item.action === 'hide' && (
                      <Pressable
                        hitSlop={8}
                        onPress={() => onRestore(item.target, item.targetType, item.targetAuthorPubkey)}>
                        <Text style={s.restore}>
                          {item.targetType === 'user' ? 'Unhide' : 'Restore'}
                        </Text>
                      </Pressable>
                    )}
                  </View>
                </View>
              </View>
            );
          }}
        />
      )}
    </View>
  );
}

const s = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  logHeaderRow: {flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.md, paddingTop: space.md},
  logHeader: {fontSize: typeScale.caption, color: colors.textSecondary, fontWeight: weight.bold, letterSpacing: 0.8},
  logHeaderCount: {fontSize: typeScale.caption, color: colors.textMuted, fontWeight: weight.semibold},
  logHeaderRule: {flex: 1, height: 1, backgroundColor: colors.border, marginLeft: space.xs},
  searchWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    margin: space.md,
    marginBottom: space.sm,
    paddingHorizontal: space.md,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
  },
  searchIcon: {fontSize: typeScale.label},
  search: {
    flex: 1,
    paddingVertical: space.sm,
    color: colors.textPrimary,
    fontSize: typeScale.body,
  },
  filterRow: {flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: space.md, gap: space.xs, marginBottom: space.xs},
  chip: {
    paddingHorizontal: space.sm,
    paddingVertical: space.xs,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  chipActive: {backgroundColor: colors.accent, borderColor: colors.accent},
  chipText: {color: colors.textSecondary, fontSize: typeScale.caption},
  chipTextActive: {color: colors.onAccent, fontWeight: weight.semibold},

  list: {padding: space.md, paddingTop: space.sm},
  card: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: space.md,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.md,
    marginBottom: space.sm,
  },
  iconTile: {
    width: 48,
    height: 48,
    borderRadius: radius.lg,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
    marginTop: 2,
  },
  iconText: {fontSize: 22},
  cardBody: {flex: 1, minWidth: 0, gap: space.xs},
  actionBadgeRow: {flexDirection: 'row', alignItems: 'center', gap: space.sm},
  actionBadge: {
    paddingHorizontal: space.sm,
    paddingVertical: 3,
    borderRadius: radius.pill,
  },
  actionBadgeText: {fontSize: typeScale.caption, fontWeight: weight.bold},
  targetTypeLabel: {fontSize: typeScale.caption, color: colors.textMuted, textTransform: 'capitalize'},
  targetText: {
    fontSize: typeScale.body,
    color: colors.textPrimary,
    lineHeight: 24,
    fontWeight: weight.medium,
  },
  cardFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.sm,
    marginTop: space.xs,
  },
  metaLine: {flex: 1, color: colors.textMuted, fontSize: typeScale.caption, fontFamily: 'monospace'},
  restore: {color: colors.accent, fontSize: typeScale.caption, fontWeight: weight.semibold},
  empty: {flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xl},
  emptyText: {color: colors.textSecondary, fontSize: typeScale.body},
});
