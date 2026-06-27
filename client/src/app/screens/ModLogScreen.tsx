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
import {colors, space, radius, type as typeScale, weight} from '../../ui/theme';

export interface ModLogScreenProps {
  /** Full action log (newest first); the screen filters it locally. */
  entries: ModLogEntry[];
  /** When true, each currently-hidden entry shows a Restore / Unhide action. */
  isModerator?: boolean;
  /** Restore a hidden post/comment, or unhide a user (decided by targetType). */
  onRestore?: (targetId: string, targetType: ModTargetType, authorPubkey?: string) => void;
}

function shortNpub(npub: string): string {
  return npub.length > 16 ? `${npub.slice(0, 12)}…${npub.slice(-4)}` : npub;
}

function shortId(id: string): string {
  return id.length > 14 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id;
}

function when(ts: number): string {
  return new Date(ts * 1000).toLocaleString();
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
      <TextInput
        style={s.search}
        placeholder="Search the mod log…"
        placeholderTextColor={colors.textMuted}
        value={search}
        onChangeText={setSearch}
        autoCapitalize="none"
        autoCorrect={false}
      />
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
          renderItem={({item}) => (
            <View style={s.card}>
              <View style={s.cardHeader}>
                <Text style={[s.badge, item.action === 'restore' ? s.badgeRestore : s.badgeHide]}>
                  {item.action === 'restore' ? 'RESTORED' : 'HIDDEN'}
                </Text>
                <Text style={s.targetType}>{item.targetType}</Text>
                <Text style={s.time}>{when(item.timestamp)}</Text>
              </View>
              {item.targetType === 'user' ? (
                <Text style={s.body}>User {shortId(item.target)}</Text>
              ) : (
                <Text style={s.body} numberOfLines={3}>
                  {item.targetContent ?? `(${shortId(item.target)} — not cached)`}
                </Text>
              )}
              {item.reason ? <Text style={s.reason}>Reason: {item.reason}</Text> : null}
              <View style={s.cardFooter}>
                <Text style={s.attribution}>by {shortNpub(item.moderatorNpub)}</Text>
                {isModerator && onRestore && item.action === 'hide' && (
                  <Pressable
                    hitSlop={8}
                    onPress={() => onRestore(item.target, item.targetType, item.targetAuthorPubkey)}>
                    <Text style={s.restore}>
                      {item.targetType === 'user' ? 'Unhide user' : 'Restore'}
                    </Text>
                  </Pressable>
                )}
              </View>
            </View>
          )}
        />
      )}
    </View>
  );
}

const s = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  search: {
    margin: space.md,
    marginBottom: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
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
  chipActive: {backgroundColor: colors.accentSoft, borderColor: colors.accent},
  chipText: {color: colors.textSecondary, fontSize: typeScale.caption},
  chipTextActive: {color: colors.accent, fontWeight: weight.semibold},

  list: {padding: space.md, paddingTop: space.sm},
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.md,
    marginBottom: space.sm,
  },
  cardHeader: {flexDirection: 'row', alignItems: 'center', gap: space.sm, marginBottom: space.xs},
  badge: {fontSize: typeScale.micro, fontWeight: weight.bold, letterSpacing: 0.5, paddingHorizontal: 6, paddingVertical: 2, borderRadius: radius.sm, overflow: 'hidden'},
  badgeHide: {color: colors.danger, backgroundColor: colors.dangerBg},
  badgeRestore: {color: colors.accent, backgroundColor: colors.accentSoft},
  targetType: {color: colors.textMuted, fontSize: typeScale.micro, textTransform: 'uppercase', letterSpacing: 0.5},
  time: {marginLeft: 'auto', color: colors.textMuted, fontSize: typeScale.micro},
  body: {color: colors.textPrimary, fontSize: typeScale.body, lineHeight: 20},
  reason: {color: colors.textSecondary, fontSize: typeScale.caption, marginTop: space.xs, fontStyle: 'italic'},
  cardFooter: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: space.xs},
  attribution: {color: colors.textMuted, fontSize: typeScale.caption},
  restore: {color: colors.accent, fontSize: typeScale.caption, fontWeight: weight.semibold},
  empty: {flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xl},
  emptyText: {color: colors.textSecondary, fontSize: 14},
});
