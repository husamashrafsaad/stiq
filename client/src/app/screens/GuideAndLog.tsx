/**
 * GuideAndLog — organizer guide (top ~3/4) + mod log (bottom) (Phase 7 / picture f).
 *
 * The organizer guide is a NIP-23 kind-30023 event published by a moderator pubkey,
 * fetched from the in-memory cache (read-only). If none is found, the section is hidden.
 * The mod log (hidden posts) sits beneath, accessible to everyone but visually secondary.
 */
import React, {useState} from 'react';
import {FlatList, Pressable, ScrollView, StyleSheet, Text, View} from 'react-native';
import type {ModeratedLogItem} from '../../feed/feed';
import type {ModLogEntry, ModTargetType} from '../../moderation/modlog';
import {PostCard} from '../../feed/components/PostCard';
import {ModLogScreen} from './ModLogScreen';
import {colors, space, radius, type as typeScale, weight} from '../../ui/theme';

const GUIDE_PREVIEW_LINES = 10;

export interface GuideAndLogProps {
  log: ModeratedLogItem[];
  /** True for the current user — mods see the log regardless of guide state. */
  isModerator: boolean;
  /** Organizer-published guide text (rendered from NIP-23 content / markdown). */
  guideText?: string;
  guideTitle?: string;
  /** Full moderator-action log. When provided, the searchable Mod Log screen replaces the
   * basic hidden-posts list. */
  entries?: ModLogEntry[];
  /** Moderator: restore a hidden post/comment, or unhide a user, from the log. */
  onRestore?: (targetId: string, targetType: ModTargetType, authorPubkey?: string) => void;
}

function shortNpub(npub: string): string {
  return npub.length > 16 ? `${npub.slice(0, 12)}…${npub.slice(-4)}` : npub;
}

function GuideCard({
  guideText,
  guideTitle,
}: {
  guideText: string;
  guideTitle: string;
}): React.JSX.Element {
  const [expanded, setExpanded] = useState(false);
  return (
    <View style={s.guideCard}>
      <Text style={s.guideEyebrow}>📌 FROM THE ORGANIZERS</Text>
      <Text style={s.guideTitle}>{guideTitle}</Text>
      <Text style={s.guideBody} numberOfLines={expanded ? undefined : 5}>
        {guideText}
      </Text>
      <Pressable onPress={() => setExpanded(e => !e)} style={s.expandBtn}>
        <Text style={s.expandBtnText}>{expanded ? 'Collapse' : 'Read full rules →'}</Text>
      </Pressable>
    </View>
  );
}

export function GuideAndLog({
  log,
  isModerator,
  guideText,
  guideTitle = 'Community Guide',
  entries,
  onRestore,
}: GuideAndLogProps): React.JSX.Element {
  const hasGuide = !!guideText;

  // Rich path: full searchable/filterable mod log (Phase D), with the guide pinned above it.
  if (entries) {
    return (
      <View style={s.root}>
        {hasGuide && <GuideCard guideText={guideText!} guideTitle={guideTitle} />}
        <ModLogScreen entries={entries} isModerator={isModerator} onRestore={onRestore} />
      </View>
    );
  }

  return (
    <ScrollView style={s.root} contentContainerStyle={s.scroll}>
      {/* ── Standing rules card ── */}
      {hasGuide && <GuideCard guideText={guideText!} guideTitle={guideTitle} />}

      {/* ── Mod log ── */}
      <View style={s.logHeader}>
        <Text style={s.logHeading}>MODERATION LOG</Text>
        {log.length > 0 && (
          <Text style={s.logCount}>{log.length} actions</Text>
        )}
      </View>
      {log.length === 0 ? (
        <View style={s.empty}>
          <Text style={s.emptyText}>Nothing has been hidden.</Text>
        </View>
      ) : (
        <FlatList
          scrollEnabled={false}
          data={log}
          keyExtractor={entry => entry.item.id}
          renderItem={({item: entry}) => (
            <View>
              <Text style={s.attribution}>{`Hidden by ${shortNpub(entry.moderatorNpub)}`}</Text>
              <PostCard item={entry.item} />
            </View>
          )}
        />
      )}
    </ScrollView>
  );
}
const s = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  scroll: {paddingBottom: space.xxl},

  // Standing rules card: accent left border
  guideCard: {
    margin: 14,
    padding: 14,
    paddingLeft: 15,
    backgroundColor: colors.surfaceAlt,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    borderLeftWidth: 3,
    borderLeftColor: colors.accent,
  },
  guideEyebrow: {
    fontSize: 11,
    color: colors.textMuted,
    fontWeight: weight.bold,
    letterSpacing: 0.8,
    marginBottom: 6,
  },
  guideTitle: {
    fontSize: 17,
    fontWeight: weight.bold,
    color: colors.textPrimary,
    marginBottom: space.sm,
  },
  guideBody: {
    fontSize: 14.5,
    color: colors.textSecondary,
    lineHeight: 23.5,
  },
  expandBtn: {marginTop: space.md, alignSelf: 'flex-start'},
  expandBtnText: {
    fontSize: 13.5,
    color: colors.accent,
    fontWeight: weight.bold,
  },

  logHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: space.md,
    paddingTop: space.lg,
    paddingBottom: space.xs,
  },
  logHeading: {
    fontSize: 11,
    color: colors.textMuted,
    fontWeight: weight.bold,
    letterSpacing: 0.8,
  },
  logCount: {
    fontSize: typeScale.caption,
    color: colors.textMuted,
  },
  empty: {alignItems: 'center', padding: space.xl},
  emptyText: {color: colors.textSecondary, fontSize: 14},
  attribution: {
    color: colors.danger,
    fontSize: typeScale.caption,
    marginTop: space.sm,
    marginHorizontal: space.md,
    opacity: 0.8,
  },
});
