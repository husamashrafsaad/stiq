/**
 * GuideAndLog — the Log tab.
 *
 * Pixel-for-pixel port of the "Stiq Log" design spec:
 *   1. An expandable "FROM THE ORGANIZERS" standing-rules card (collapsed by default).
 *   2. The MODERATION LOG — a searchable, category-filterable timeline of every moderator action,
 *      grouped by day (Today / Yesterday / Earlier). Each row shows the action, the moderator's
 *      gradient identity, the removed snippet and flair-style tags.
 *   3. Tapping a row opens a detail bottom-sheet revealing the removed content (tappable to open
 *      the original post & comments) and the moderator's reason.
 *
 * The organizer guide is a NIP-23 kind-30023 event published by a moderator pubkey, fetched from
 * the in-memory cache (read-only). If none is found, the card is hidden. The mod log is built from
 * cached events by moderation/modlog and is visible to everyone.
 */
import React, {useMemo, useState} from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {nip19} from 'nostr-tools';
import type {ModeratedLogItem} from '../../feed/feed';
import {
  filterModLog,
  type ModLogEntry,
  type ModAction,
  type ModTargetType,
} from '../../moderation/modlog';
import {decodeNameHeader} from '../../profile/displayName';
import type {GradientSpec} from '../../media/gradient';
import {GradientAvatar} from '../../ui/GradientAvatar';
import {colors} from '../../ui/theme';

// ── Props ──────────────────────────────────────────────────────────────────────

export interface GuideAndLogProps {
  /** Legacy hidden-posts list (kept for back-compat; the rich `entries` log supersedes it). */
  log?: ModeratedLogItem[];
  /** True for the current user — mods may restore from the detail sheet. */
  isModerator: boolean;
  /** Organizer-published guide text (NIP-23 content), and its title + last-updated time. */
  guideText?: string;
  guideTitle?: string;
  /** Unix-seconds the guide was last published (for the "updated 2d ago" footer). */
  guideUpdatedAt?: number;
  /** Full moderator-action log, newest first. */
  entries?: ModLogEntry[];
  /** Resolve a peer's display name + gradient identity for rendering. */
  getProfile?: (pubkey: string) => {name?: string; gradient?: GradientSpec | null} | undefined;
  /** Open the original post/comment behind a log entry (by target event id). */
  onOpenPost?: (targetId: string) => void;
  /** Moderator: restore a hidden post/comment, or unhide a user, from the log. */
  onRestore?: (targetId: string, targetType: ModTargetType, authorPubkey?: string) => void;
}

// ── Pure helpers ─────────────────────────────────────────────────────────────

function shortNpub(npub: string): string {
  return npub.length > 16 ? `${npub.slice(0, 12)}…${npub.slice(-4)}` : npub;
}

function safeNpub(hex: string): string {
  try {
    return nip19.npubEncode(hex);
  } catch {
    return hex;
  }
}

/** Relative age, design-style: "25m" / "1h" / "3h" / "2d". */
function relTime(tsSeconds: number, nowMs: number): string {
  const mins = Math.max(0, Math.round((nowMs / 1000 - tsSeconds) / 60));
  if (mins < 1) return 'now';
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  return `${Math.floor(hrs / 24)}d`;
}

/** Day bucket from age, matching the design's Today / Yesterday / Earlier grouping. */
function dayBucket(tsSeconds: number, nowMs: number): 'Today' | 'Yesterday' | 'Earlier' {
  const mins = (nowMs / 1000 - tsSeconds) / 60;
  if (mins < 1440) return 'Today';
  if (mins < 2880) return 'Yesterday';
  return 'Earlier';
}

type StatusKind = 'Removed' | 'Banned' | 'Restored';

interface Row {
  key: string;
  /** Filter category: maps to the All / Posts / Comments / Other chips. */
  cat: 'post' | 'comment' | 'other';
  glyph: string;
  actionLabel: string;
  status: StatusKind;
  at: string;
  // moderator identity
  modName: string;
  modSeed: string;
  modGradient?: GradientSpec | null;
  // targeted author identity
  authorName: string;
  authorSeed: string;
  authorGradient?: GradientSpec | null;
  snippet: string;
  reason: string;
  tags: string[];
  viewLabel: string;
  target: string;
  targetType: ModTargetType;
  targetAuthorPubkey?: string;
  action: ModAction;
}

/** Map an action + target type to its glyph, human label, filter category and status. */
function actionShape(action: ModAction, targetType: ModTargetType): {
  glyph: string;
  label: string;
  cat: 'post' | 'comment' | 'other';
  status: StatusKind;
} {
  if (action === 'restore') {
    if (targetType === 'user') return {glyph: '↩️', label: 'Reinstated a member', cat: 'other', status: 'Restored'};
    if (targetType === 'comment') return {glyph: '↩️', label: 'Restored a comment', cat: 'comment', status: 'Restored'};
    return {glyph: '↩️', label: 'Restored a post', cat: 'post', status: 'Restored'};
  }
  if (targetType === 'user') return {glyph: '🚫', label: 'Removed a member', cat: 'other', status: 'Banned'};
  if (targetType === 'comment') return {glyph: '🗑', label: 'Removed a comment', cat: 'comment', status: 'Removed'};
  return {glyph: '🗑', label: 'Removed a post', cat: 'post', status: 'Removed'};
}

/** Derive flair tags wired to the mod action: the NIP-56 report type, plus any #hashtags the
 *  moderator wrote in the reason. Falls back to a bare single-keyword reason. */
function deriveTags(reportType: string | undefined, reason: string | undefined): string[] {
  const tags = new Set<string>();
  if (reportType?.trim()) tags.add(`#${reportType.trim().toLowerCase()}`);
  for (const h of reason?.match(/#[\p{L}\p{N}_-]+/gu) ?? []) tags.add(h.toLowerCase());
  if (tags.size === 0 && reason) {
    const trimmed = reason.trim();
    // A bare report-type keyword (e.g. "spam", "harassment") becomes one tag; prose stays untagged.
    if (trimmed && !/\s/.test(trimmed) && trimmed.length <= 24) tags.add(`#${trimmed.toLowerCase()}`);
  }
  return [...tags].slice(0, 3);
}

function buildRows(
  entries: ModLogEntry[],
  getProfile: GuideAndLogProps['getProfile'],
  nowMs: number,
): Row[] {
  return entries.map(e => {
    const shape = actionShape(e.action, e.targetType);
    const modProfile = getProfile?.(e.moderatorPubkey);
    const modName = modProfile?.name?.trim() || shortNpub(e.moderatorNpub);

    // For user targets the "author" is the removed member; their pubkey is the target itself.
    const authorPubkey = e.targetAuthorPubkey ?? (e.targetType === 'user' ? e.target : undefined);
    const authorProfile = authorPubkey ? getProfile?.(authorPubkey) : undefined;
    const authorName =
      authorProfile?.name?.trim() || (authorPubkey ? shortNpub(safeNpub(authorPubkey)) : 'a member');

    const cleanSnippet = e.targetContent ? decodeNameHeader(e.targetContent).text.trim() : '';
    const snippet =
      cleanSnippet ||
      (e.targetType === 'user' ? 'Member removed from the community.' : 'Content removed by a moderator.');

    return {
      key: e.key,
      cat: shape.cat,
      glyph: shape.glyph,
      actionLabel: shape.label,
      status: shape.status,
      at: relTime(e.timestamp, nowMs),
      modName,
      modSeed: e.moderatorPubkey,
      modGradient: modProfile?.gradient ?? null,
      authorName,
      authorSeed: authorPubkey ?? e.moderatorPubkey,
      authorGradient: authorProfile?.gradient ?? null,
      snippet,
      reason: e.reason?.trim() || 'Removed by a moderator under the community rules.',
      tags: deriveTags(e.reportType, e.reason),
      viewLabel: e.targetType === 'comment' ? 'View comment in context' : 'View post & comments',
      target: e.target,
      targetType: e.targetType,
      targetAuthorPubkey: e.targetAuthorPubkey,
      action: e.action,
    };
  });
}

function statusColors(status: StatusKind): {fg: string; bg: string} {
  if (status === 'Restored') return {fg: colors.success, bg: colors.successBg};
  return {fg: colors.danger, bg: colors.dangerBg};
}

// ── Identity dot ─────────────────────────────────────────────────────────────

function Dot({
  size,
  gradient,
  seed,
}: {
  size: number;
  gradient?: GradientSpec | null;
  seed: string;
}): React.JSX.Element {
  return <GradientAvatar size={size} shape="circle" gradient={gradient ?? undefined} seed={seed} />;
}

// ── Organizer standing-rules card ────────────────────────────────────────────

function GuideCard({
  guideText,
  guideTitle,
  guideUpdatedAt,
  nowMs,
}: {
  guideText: string;
  guideTitle: string;
  guideUpdatedAt?: number;
  nowMs: number;
}): React.JSX.Element {
  const [expanded, setExpanded] = useState(false);
  const updated = guideUpdatedAt ? ` · updated ${relTime(guideUpdatedAt, nowMs)} ago` : '';
  return (
    <View style={s.guideWrap}>
      <View style={s.guideCard}>
        <Text style={s.guideEyebrow}>📌 FROM THE ORGANIZERS</Text>
        <Text style={s.guideTitle}>{guideTitle}</Text>
        <Text style={s.guideBody} numberOfLines={expanded ? undefined : 5}>
          {guideText}
        </Text>
        <Pressable onPress={() => setExpanded(e => !e)} hitSlop={6} style={s.guideToggle}>
          <Text style={s.guideToggleText}>
            {expanded ? 'Show less' : 'Read full rules'}
            <Text style={s.guideChevron}>{expanded ? '  ⌃' : '  ⌄'}</Text>
          </Text>
        </Pressable>
        <View style={s.guideFooter}>
          <Text style={s.guideMeta}>{`Set by the organizers${updated}`}</Text>
        </View>
      </View>
    </View>
  );
}

// ── Log entry card (grouped layout) ──────────────────────────────────────────

function EntryCard({row, onOpen}: {row: Row; onOpen: () => void}): React.JSX.Element {
  return (
    <Pressable onPress={onOpen} style={s.entryCard}>
      <View style={s.entryGlyphTile}>
        <Text style={s.entryGlyph}>{row.glyph}</Text>
      </View>
      <View style={s.entryBody}>
        <View style={s.entryTopRow}>
          <Text style={s.entryAction}>{row.actionLabel}</Text>
          <View style={s.flex1} />
          <Text style={s.entryAt}>{row.at}</Text>
        </View>
        <View style={s.entryModRow}>
          <Dot size={18} gradient={row.modGradient} seed={row.modSeed} />
          <Text style={s.entryModLine}>{`by ${row.modName}`}</Text>
        </View>
        <Text style={s.entrySnippet} numberOfLines={1}>
          {row.snippet}
        </Text>
        {row.tags.length > 0 && (
          <View style={s.entryTags}>
            {row.tags.map(t => (
              <View key={t} style={s.tagPill}>
                <Text style={s.tagPillText}>{t}</Text>
              </View>
            ))}
          </View>
        )}
      </View>
    </Pressable>
  );
}

// ── Detail bottom-sheet ──────────────────────────────────────────────────────

function DetailSheet({
  row,
  isModerator,
  onClose,
  onOpenPost,
  onRestore,
}: {
  row: Row;
  isModerator: boolean;
  onClose: () => void;
  onOpenPost?: (targetId: string) => void;
  onRestore?: (targetId: string, targetType: ModTargetType, authorPubkey?: string) => void;
}): React.JSX.Element {
  const sc = statusColors(row.status);
  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <View style={s.sheetRoot}>
        <Pressable style={s.scrim} onPress={onClose} />
        <View style={s.sheet}>
          <View style={s.sheetHandleWrap}>
            <View style={s.sheetHandle} />
          </View>
          <ScrollView contentContainerStyle={s.sheetContent} showsVerticalScrollIndicator={false}>
            {/* header */}
            <View style={s.sheetHeader}>
              <View style={s.sheetGlyphTile}>
                <Text style={s.sheetGlyph}>{row.glyph}</Text>
              </View>
              <View style={s.flex1}>
                <Text style={s.sheetTitle}>{row.actionLabel}</Text>
                <Text style={s.sheetWhere}>{`${row.at} ago`}</Text>
              </View>
            </View>

            {row.tags.length > 0 && (
              <View style={s.sheetTags}>
                {row.tags.map(t => (
                  <View key={t} style={s.sheetTagPill}>
                    <Text style={s.sheetTagText}>{t}</Text>
                  </View>
                ))}
              </View>
            )}

            {/* removed content */}
            <Text style={s.sheetEyebrow}>REMOVED CONTENT</Text>
            <Pressable
              style={s.removedCard}
              onPress={onOpenPost ? () => onOpenPost(row.target) : undefined}>
              <View style={s.removedAuthorRow}>
                <Dot size={24} gradient={row.authorGradient} seed={row.authorSeed} />
                <Text style={s.removedAuthorName}>{row.authorName}</Text>
                <View style={s.flex1} />
                <View style={[s.statusTag, {backgroundColor: sc.bg}]}>
                  <Text style={[s.statusTagText, {color: sc.fg}]}>{row.status.toUpperCase()}</Text>
                </View>
              </View>
              <Text style={s.removedSnippet}>{row.snippet}</Text>
              {onOpenPost && (
                <View style={s.removedViewRow}>
                  <Text style={s.removedViewText}>{`${row.viewLabel} ›`}</Text>
                </View>
              )}
            </Pressable>

            {/* reason */}
            <Text style={s.sheetEyebrow}>REASON</Text>
            <Text style={s.reasonText}>{row.reason}</Text>

            {/* moderator */}
            <View style={s.modCard}>
              <Dot size={30} gradient={row.modGradient} seed={row.modSeed} />
              <View style={s.flex1}>
                <Text style={s.modCardName}>{row.modName}</Text>
                <Text style={s.modCardSub}>{`Moderator · ${row.at} ago`}</Text>
              </View>
              {isModerator && onRestore && row.action === 'hide' && (
                <Pressable
                  hitSlop={8}
                  onPress={() => onRestore(row.target, row.targetType, row.targetAuthorPubkey)}>
                  <Text style={s.restoreBtn}>
                    {row.targetType === 'user' ? 'Unhide' : 'Restore'}
                  </Text>
                </Pressable>
              )}
            </View>

            <Text style={s.sheetFooter}>
              🔒 Removed content stays hidden from the feed but is kept in this append-only log.
            </Text>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

// ── Filter chips ─────────────────────────────────────────────────────────────

type CatFilter = 'all' | 'post' | 'comment' | 'other';
const CHIPS: {id: CatFilter; label: string}[] = [
  {id: 'all', label: 'All'},
  {id: 'post', label: 'Posts'},
  {id: 'comment', label: 'Comments'},
  {id: 'other', label: 'Other'},
];

// ── Screen ───────────────────────────────────────────────────────────────────

export function GuideAndLog({
  isModerator,
  guideText,
  guideTitle = 'Community standing rules',
  guideUpdatedAt,
  entries = [],
  getProfile,
  onOpenPost,
  onRestore,
}: GuideAndLogProps): React.JSX.Element {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<CatFilter>('all');
  const [openKey, setOpenKey] = useState<string | null>(null);

  // One "now" per render keeps every relative timestamp consistent within a frame.
  const nowMs = Date.now();

  const allRows = useMemo(() => buildRows(entries, getProfile, nowMs), [entries, getProfile, nowMs]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return allRows.filter(r => {
      if (filter !== 'all' && r.cat !== filter) return false;
      if (!q) return true;
      return [r.actionLabel, r.snippet, r.modName, r.authorName, ...r.tags]
        .join(' ')
        .toLowerCase()
        .includes(q);
    });
  }, [allRows, query, filter]);

  // Group filtered rows by day, preserving the newest-first order within each bucket.
  const groups = useMemo(() => {
    const order: Array<'Today' | 'Yesterday' | 'Earlier'> = ['Today', 'Yesterday', 'Earlier'];
    const byDay: Record<string, Row[]> = {};
    for (const r of rows) {
      const entry = entries.find(e => e.key === r.key);
      const bucket = entry ? dayBucket(entry.timestamp, nowMs) : 'Earlier';
      (byDay[bucket] = byDay[bucket] ?? []).push(r);
    }
    return order.filter(o => byDay[o]?.length).map(o => ({label: o, items: byDay[o]!}));
  }, [rows, entries, nowMs]);

  const total = allRows.length;
  const filtering = !!query.trim() || filter !== 'all';
  const countLabel = filtering ? `${rows.length} of ${total}` : `${total} action${total === 1 ? '' : 's'}`;

  const openRow = openKey ? allRows.find(r => r.key === openKey) ?? null : null;

  return (
    <View style={s.root}>
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={s.scroll}>
        {/* organizer standing rules */}
        {!!guideText && (
          <GuideCard
            guideText={guideText}
            guideTitle={guideTitle}
            guideUpdatedAt={guideUpdatedAt}
            nowMs={nowMs}
          />
        )}

        {/* mod log header + count */}
        <View style={s.logHeader}>
          <Text style={s.logHeading}>MODERATION LOG</Text>
          <Text style={s.logCount}>{countLabel}</Text>
        </View>

        {/* search */}
        <View style={s.searchWrap}>
          <View style={s.searchBox}>
            <Text style={s.searchIcon}>🔍</Text>
            <TextInput
              style={s.searchInput}
              placeholder="Search removals, tags, moderators…"
              placeholderTextColor={colors.textMuted}
              value={query}
              onChangeText={setQuery}
              autoCapitalize="none"
              autoCorrect={false}
            />
          </View>
        </View>

        {/* filter chips */}
        <View style={s.chipRow}>
          {CHIPS.map(c => {
            const active = filter === c.id;
            return (
              <Pressable
                key={c.id}
                onPress={() => setFilter(c.id)}
                style={[s.chip, active ? s.chipActive : s.chipInactive]}>
                <Text style={[s.chipText, active ? s.chipTextActive : s.chipTextInactive]}>
                  {c.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {/* grouped timeline */}
        {groups.length === 0 ? (
          <Text style={s.empty}>
            {total === 0 ? 'Nothing has been moderated yet.' : 'Nothing matches your search.'}
          </Text>
        ) : (
          <View style={s.list}>
            {groups.map(g => (
              <View key={g.label}>
                <Text style={s.groupLabel}>{g.label.toUpperCase()}</Text>
                <View style={s.groupItems}>
                  {g.items.map(r => (
                    <EntryCard key={r.key} row={r} onOpen={() => setOpenKey(r.key)} />
                  ))}
                </View>
              </View>
            ))}
          </View>
        )}
      </ScrollView>

      {openRow && (
        <DetailSheet
          row={openRow}
          isModerator={isModerator}
          onClose={() => setOpenKey(null)}
          onOpenPost={
            onOpenPost
              ? targetId => {
                  setOpenKey(null);
                  onOpenPost(targetId);
                }
              : undefined
          }
          onRestore={onRestore}
        />
      )}
    </View>
  );
}

// ── Styles ───────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  scroll: {paddingBottom: 32},
  flex1: {flex: 1},

  // organizer card
  guideWrap: {paddingHorizontal: 14, paddingTop: 14, paddingBottom: 4},
  guideCard: {
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: colors.border,
    borderLeftWidth: 3,
    borderLeftColor: colors.accent,
    borderRadius: 12,
    paddingVertical: 14,
    paddingHorizontal: 15,
  },
  guideEyebrow: {
    fontSize: 11,
    color: colors.textMuted,
    fontWeight: '700',
    letterSpacing: 0.88,
    marginBottom: 8,
  },
  guideTitle: {fontSize: 17, fontWeight: '700', color: colors.textPrimary, marginBottom: 9},
  guideBody: {fontSize: 14.5, lineHeight: 23.5, color: colors.textSecondary},
  guideToggle: {marginTop: 11, alignSelf: 'flex-start'},
  guideToggleText: {fontSize: 13.5, fontWeight: '600', color: colors.accent},
  guideChevron: {fontSize: 11, color: colors.accent},
  guideFooter: {marginTop: 12, paddingTop: 11, borderTopWidth: 1, borderTopColor: colors.border},
  guideMeta: {fontSize: 11.5, color: colors.textMuted},

  // mod log header
  logHeader: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingTop: 16,
    paddingBottom: 9,
  },
  logHeading: {fontSize: 11, color: colors.textMuted, fontWeight: '700', letterSpacing: 0.88},
  logCount: {fontSize: 11.5, color: colors.textMuted},

  // search
  searchWrap: {paddingHorizontal: 14, paddingBottom: 10},
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingVertical: 9,
    paddingHorizontal: 12,
  },
  searchIcon: {fontSize: 14, opacity: 0.7},
  searchInput: {flex: 1, padding: 0, color: colors.textPrimary, fontSize: 14},

  // filter chips
  chipRow: {flexDirection: 'row', gap: 7, paddingHorizontal: 14, paddingBottom: 12},
  chip: {borderRadius: 999, borderWidth: 1, paddingVertical: 6, paddingHorizontal: 14},
  chipActive: {backgroundColor: colors.accent, borderColor: colors.accent},
  chipInactive: {backgroundColor: 'transparent', borderColor: colors.borderLight},
  chipText: {fontSize: 12.5, fontWeight: '600'},
  chipTextActive: {color: '#ffffff'},
  chipTextInactive: {color: colors.textSecondary},

  // list
  list: {paddingHorizontal: 14, paddingBottom: 18},
  groupLabel: {
    fontSize: 11,
    color: colors.textMuted,
    fontWeight: '700',
    letterSpacing: 0.88,
    paddingTop: 6,
    paddingHorizontal: 2,
    paddingBottom: 9,
  },
  groupItems: {gap: 9, marginBottom: 16},
  empty: {textAlign: 'center', color: colors.textMuted, fontSize: 14, paddingVertical: 30, paddingHorizontal: 24},

  // entry card
  entryCard: {
    flexDirection: 'row',
    gap: 11,
    alignItems: 'flex-start',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 13,
  },
  entryGlyphTile: {
    width: 30,
    height: 30,
    borderRadius: 9,
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: colors.borderLight,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 1,
  },
  entryGlyph: {fontSize: 15},
  entryBody: {flex: 1, minWidth: 0},
  entryTopRow: {flexDirection: 'row', alignItems: 'center', gap: 8},
  entryAction: {fontSize: 14.5, fontWeight: '600', color: colors.textPrimary},
  entryAt: {fontSize: 11.5, color: colors.textMuted},
  entryModRow: {flexDirection: 'row', alignItems: 'center', gap: 7, marginTop: 5},
  entryModLine: {fontSize: 12.5, color: colors.textSecondary},
  entrySnippet: {
    borderLeftWidth: 2,
    borderLeftColor: colors.borderLight,
    paddingLeft: 10,
    marginTop: 9,
    fontSize: 13,
    color: colors.textSecondary,
    lineHeight: 19,
    fontStyle: 'italic',
  },
  entryTags: {flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 10},
  tagPill: {
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 999,
    paddingVertical: 2,
    paddingHorizontal: 8,
  },
  tagPillText: {fontSize: 11, color: colors.textSecondary},

  // detail sheet
  sheetRoot: {flex: 1, justifyContent: 'flex-end'},
  scrim: {...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.6)'},
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    borderTopWidth: 1,
    borderTopColor: colors.borderLight,
    paddingTop: 8,
    paddingBottom: 20,
    maxHeight: '90%',
  },
  sheetHandleWrap: {alignItems: 'center', paddingTop: 6, paddingBottom: 14},
  sheetHandle: {width: 38, height: 5, borderRadius: 3, backgroundColor: colors.borderLight},
  sheetContent: {paddingHorizontal: 18},
  sheetHeader: {flexDirection: 'row', alignItems: 'center', gap: 12},
  sheetGlyphTile: {
    width: 42,
    height: 42,
    borderRadius: 12,
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: colors.borderLight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sheetGlyph: {fontSize: 20},
  sheetTitle: {fontSize: 18, fontWeight: '700', color: colors.textPrimary},
  sheetWhere: {fontSize: 12.5, color: colors.textMuted, marginTop: 2},
  sheetTags: {flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 14},
  sheetTagPill: {
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: colors.borderLight,
    borderRadius: 999,
    paddingVertical: 3,
    paddingHorizontal: 10,
  },
  sheetTagText: {fontSize: 11.5, color: colors.textSecondary},
  sheetEyebrow: {
    fontSize: 11,
    color: colors.textMuted,
    fontWeight: '700',
    letterSpacing: 0.88,
    marginTop: 18,
    marginBottom: 8,
  },
  removedCard: {
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    paddingVertical: 13,
    paddingHorizontal: 14,
  },
  removedAuthorRow: {flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 9},
  removedAuthorName: {fontSize: 13, fontWeight: '600', color: colors.textSecondary},
  statusTag: {borderRadius: 999, paddingVertical: 2, paddingHorizontal: 8},
  statusTagText: {fontSize: 10, fontWeight: '700', letterSpacing: 0.4},
  removedSnippet: {fontSize: 15, color: colors.textPrimary, lineHeight: 22.5, opacity: 0.85},
  removedViewRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 11,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  removedViewText: {color: colors.accent, fontSize: 12.5, fontWeight: '600'},
  reasonText: {fontSize: 14.5, color: colors.textSecondary, lineHeight: 22.5},
  modCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    marginTop: 16,
    paddingVertical: 11,
    paddingHorizontal: 13,
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
  },
  modCardName: {fontSize: 13.5, fontWeight: '600', color: colors.textPrimary},
  modCardSub: {fontSize: 11.5, color: colors.textMuted},
  restoreBtn: {color: colors.accent, fontSize: 12.5, fontWeight: '600'},
  sheetFooter: {flexDirection: 'row', marginTop: 14, fontSize: 12, color: colors.textMuted, lineHeight: 18},
});
