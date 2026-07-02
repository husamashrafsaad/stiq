/**
 * DraftsScreen — the full-page Drafts surface (design_handoff_drafts).
 *
 * The list of posts you started but didn't publish: grouped by recency (Today · This week ·
 * Older), filterable by type (All · Notes · Articles · Channels), each card carrying a
 * readiness status computed with the SAME rules the composer enforces (draftStatus →
 * evaluatePost), so a draft and the editor never disagree about publishability.
 *
 * Reached from the composer's Drafts link (and Settings). ‹ Back / New / tapping a card all
 * return to the composer; ⋯ opens an action sheet (Continue editing · Duplicate · Delete);
 * Delete fades the card out and offers a 3.6s Undo toast.
 */
import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  Animated,
  Easing,
  Modal,
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {colors} from '../../ui/theme';
import {GradientAvatar} from '../../ui/GradientAvatar';
import type {GradientSpec} from '../../media/gradient';
import type {Draft, DraftLocation} from '../drafts';
import {DEFAULT_LABELS, labelMetaFor, normalizeLabels, type LabelConfig} from '../labels';
import {DEFAULT_POST_RULES, type PostRules} from '../postRules';
import {
  draftCountLabel,
  draftKind,
  draftSnippet,
  draftStatus,
  draftWhen,
  filterDrafts,
  groupDrafts,
  type DraftFilter,
} from '../draftStatus';

export interface DraftsScreenProps {
  visible: boolean;
  drafts: Draft[];
  onClose: () => void;
  /** "New" → the composer (a fresh post). */
  onNew: () => void;
  /** Card tap / "Continue editing" → open the draft in its composer/home surface. */
  onResume: (draft: Draft) => void;
  /** Remove the draft from the store + list (the card has already faded out). */
  onDelete: (draft: Draft) => void;
  /** Undo a delete: re-insert the draft (same id + savedAt). */
  onRestore: (draft: Draft) => void;
  /** Duplicate: caller deep-copies with a new id and savedAt = now (lands at the top of Today). */
  onDuplicate: (draft: Draft) => void;
  /** Organizer post rules — drives the per-card readiness status. */
  postRules?: PostRules;
  /** Organizer label set — resolves a draft's label chip color/name. */
  labels?: LabelConfig;
  /** Resolve the identity gradient of a draft's channel destination (chip on the card). */
  locationGradient?: (loc: DraftLocation & {kind: 'channel'}) => GradientSpec | null | undefined;
}

const FILTERS: {id: DraftFilter; label: string}[] = [
  {id: 'all', label: 'All'},
  {id: 'note', label: 'Notes'},
  {id: 'article', label: 'Articles'},
  {id: 'channel', label: 'Channels'},
];

const UNDO_TOAST_MS = 3600;
const SHEET_EASING = Easing.bezier(0.3, 0.85, 0.3, 1);

export function DraftsScreen({
  visible,
  drafts,
  onClose,
  onNew,
  onResume,
  onDelete,
  onRestore,
  onDuplicate,
  postRules = DEFAULT_POST_RULES,
  labels: labelsProp,
  locationGradient,
}: DraftsScreenProps): React.JSX.Element {
  const [filter, setFilter] = useState<DraftFilter>('all');
  /** Draft whose ⋯ action sheet is open, or null. */
  const [sheetDraft, setSheetDraft] = useState<Draft | null>(null);
  /** Draft currently fading out ahead of deletion, or null. */
  const [removingId, setRemovingId] = useState<string | null>(null);
  /** Last deleted draft — the Undo toast's payload; null hides the toast. */
  const [undoDraft, setUndoDraft] = useState<Draft | null>(null);
  const toastAnim = useRef(new Animated.Value(0)).current; // 0 = hidden, 1 = shown
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const labels = useMemo(() => normalizeLabels(labelsProp) ?? DEFAULT_LABELS, [labelsProp]);

  // Reset transient UI whenever the screen reopens.
  useEffect(() => {
    if (visible) return;
    setFilter('all');
    setSheetDraft(null);
    setRemovingId(null);
    setUndoDraft(null);
    toastAnim.setValue(0);
    if (undoTimer.current) clearTimeout(undoTimer.current);
  }, [visible, toastAnim]);
  useEffect(() => () => { if (undoTimer.current) clearTimeout(undoTimer.current); }, []);

  const filtered = useMemo(() => filterDrafts(drafts, filter), [drafts, filter]);
  const groups = useMemo(() => groupDrafts(filtered), [filtered]);

  const hideToast = useCallback((): void => {
    if (undoTimer.current) clearTimeout(undoTimer.current);
    Animated.timing(toastAnim, {
      toValue: 0,
      duration: 260,
      easing: SHEET_EASING,
      useNativeDriver: true,
    }).start(({finished}) => { if (finished) setUndoDraft(null); });
  }, [toastAnim]);

  const showToast = useCallback((d: Draft): void => {
    if (undoTimer.current) clearTimeout(undoTimer.current);
    setUndoDraft(d);
    Animated.timing(toastAnim, {
      toValue: 1,
      duration: 260,
      easing: SHEET_EASING,
      useNativeDriver: true,
    }).start();
    undoTimer.current = setTimeout(hideToast, UNDO_TOAST_MS);
  }, [toastAnim, hideToast]);

  /** Sheet "Delete draft": close the sheet and start the card's fade-out. */
  const requestDelete = (d: Draft): void => {
    setSheetDraft(null);
    setRemovingId(d.id);
  };
  /** Card fade finished → actually delete, then offer Undo. */
  const finishDelete = useCallback((d: Draft): void => {
    setRemovingId(null);
    onDelete(d);
    showToast(d);
  }, [onDelete, showToast]);

  const undo = (): void => {
    if (undoDraft) onRestore(undoDraft);
    hideToast();
  };

  const toastTranslate = toastAnim.interpolate({inputRange: [0, 1], outputRange: [96, 0]});

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={s.page}>
        {/* Top bar: ‹ Back · Drafts · New */}
        <View style={s.topbar}>
          <Pressable onPress={onClose} hitSlop={10} accessibilityLabel="back">
            <Text style={s.topbarBtn}>‹ Back</Text>
          </Pressable>
          <Text style={s.topbarTitle}>Drafts</Text>
          <Pressable onPress={onNew} hitSlop={10} accessibilityLabel="new post">
            <Text style={[s.topbarBtn, s.topbarNew]}>New</Text>
          </Pressable>
        </View>

        {/* Subhead: H1 + total count (always the full count, not the filtered subset) */}
        <View style={s.subhead}>
          <Text style={s.h1}>Drafts</Text>
          <Text style={s.saved}>{`${drafts.length} saved`}</Text>
        </View>

        {/* Filter chips */}
        <View style={s.filters}>
          {FILTERS.map(f => {
            const active = filter === f.id;
            return (
              <Pressable
                key={f.id}
                style={[s.fchip, active && s.fchipActive]}
                onPress={() => setFilter(f.id)}
                accessibilityRole="button"
                accessibilityState={{selected: active}}>
                <Text style={[s.fchipText, active && s.fchipTextActive]}>{f.label}</Text>
              </Pressable>
            );
          })}
        </View>

        {/* Grouped list / empty state */}
        <ScrollView style={s.scroll} contentContainerStyle={s.scrollContent}>
          {groups.length === 0 ? (
            <View style={s.empty}>
              <Text style={s.emptyGlyph}>✎</Text>
              <Text style={s.emptyTitle}>No drafts here</Text>
              <Text style={s.emptySub}>Drafts you don't publish will wait for you here.</Text>
            </View>
          ) : (
            groups.map((g, gi) => (
              <View key={g.bucket}>
                <Text style={[s.groupH, gi === 0 && s.groupHFirst]}>{g.bucket.toUpperCase()}</Text>
                {g.drafts.map(d => (
                  <DraftCard
                    key={d.id}
                    draft={d}
                    rules={postRules}
                    labels={labels}
                    gradient={
                      d.location?.kind === 'channel'
                        ? locationGradient?.(d.location) ?? null
                        : null
                    }
                    removing={removingId === d.id}
                    onPress={() => onResume(d)}
                    onMore={() => setSheetDraft(d)}
                    onRemoved={() => finishDelete(d)}
                  />
                ))}
              </View>
            ))
          )}
        </ScrollView>

        {/* Undo toast */}
        {undoDraft && (
          <Animated.View style={[s.toast, {transform: [{translateY: toastTranslate}], opacity: toastAnim}]}>
            <Text style={s.toastText}>Draft deleted</Text>
            <Pressable onPress={undo} hitSlop={10}>
              <Text style={s.toastUndo}>Undo</Text>
            </Pressable>
          </Animated.View>
        )}

        {/* ⋯ action sheet */}
        <Modal
          visible={sheetDraft !== null}
          transparent
          animationType="slide"
          onRequestClose={() => setSheetDraft(null)}>
          <Pressable style={s.scrim} onPress={() => setSheetDraft(null)}>
            <Pressable style={s.sheetWrap} onPress={() => {}}>
              {sheetDraft && (
                <>
                  <View style={s.sheetCard}>
                    <View style={s.sheetPeek}>
                      <Text style={s.sheetPeekKind}>
                        {draftKind(sheetDraft) === 'article' ? 'Article' : 'Note'}
                      </Text>
                      <Text style={s.sheetPeekTitle} numberOfLines={1}>
                        {sheetDraft.title.trim() || draftSnippet(sheetDraft.content) || 'Empty draft'}
                      </Text>
                    </View>
                    <Pressable
                      style={s.sheetAct}
                      onPress={() => { const d = sheetDraft; setSheetDraft(null); onResume(d); }}>
                      <Text style={s.sheetGlyph}>✐</Text>
                      <Text style={s.sheetActText}>Continue editing</Text>
                    </Pressable>
                    {/* A channel draft IS its space's single in-progress slot — a copy would be
                        unreachable from that space, so Duplicate is feed-drafts-only. */}
                    {sheetDraft.location?.kind !== 'channel' && (
                      <Pressable
                        style={s.sheetAct}
                        onPress={() => { const d = sheetDraft; setSheetDraft(null); onDuplicate(d); }}>
                        <Text style={s.sheetGlyph}>⧉</Text>
                        <Text style={s.sheetActText}>Duplicate</Text>
                      </Pressable>
                    )}
                    <Pressable style={s.sheetAct} onPress={() => requestDelete(sheetDraft)}>
                      <Text style={s.sheetGlyph}>🗑</Text>
                      <Text style={[s.sheetActText, s.sheetDanger]}>Delete draft</Text>
                    </Pressable>
                  </View>
                  <Pressable style={s.sheetCancel} onPress={() => setSheetDraft(null)}>
                    <Text style={s.sheetCancelText}>Cancel</Text>
                  </Pressable>
                </>
              )}
            </Pressable>
          </Pressable>
        </Modal>
      </SafeAreaView>
    </Modal>
  );
}

// ── Draft card ───────────────────────────────────────────────────────────────

interface DraftCardProps {
  draft: Draft;
  rules: PostRules;
  labels: LabelConfig;
  gradient: GradientSpec | null | undefined;
  /** True while the card is fading out ahead of deletion. */
  removing: boolean;
  onPress: () => void;
  onMore: () => void;
  /** Fade-out finished — commit the delete. */
  onRemoved: () => void;
}

function DraftCard({
  draft,
  rules,
  labels,
  gradient,
  removing,
  onPress,
  onMore,
  onRemoved,
}: DraftCardProps): React.JSX.Element {
  const anim = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (!removing) return;
    Animated.timing(anim, {toValue: 0, duration: 200, useNativeDriver: true}).start(
      ({finished}) => { if (finished) onRemoved(); },
    );
  }, [removing, anim, onRemoved]);

  const kind = draftKind(draft);
  const status = draftStatus(draft, rules);
  const snippet = draftSnippet(draft.content);
  const labelMeta = draft.label ? labelMetaFor(draft.label, labels) : null;
  const channel = draft.location?.kind === 'channel' ? draft.location : null;

  return (
    <Animated.View
      style={{
        opacity: anim,
        transform: [{scale: anim.interpolate({inputRange: [0, 1], outputRange: [0.96, 1]})}],
      }}>
      <Pressable
        style={({pressed}) => [s.card, pressed && s.cardPressed]}
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={`draft: ${draft.title.trim() || snippet || 'empty draft'}`}>
        {/* Top row: kind eyebrow · channel chip · label chip · time */}
        <View style={s.cardTop}>
          <Text style={s.kindEyebrow}>{kind === 'article' ? 'ARTICLE' : 'NOTE'}</Text>
          {channel && (
            <View style={s.chanChip}>
              <GradientAvatar gradient={gradient} seed={channel.channelId} size={12} radius={4} />
              <Text style={s.chanName} numberOfLines={1}>{channel.channelName}</Text>
            </View>
          )}
          {labelMeta && (
            <View style={[s.labelChip, {backgroundColor: labelMeta.bg}]}>
              <Text style={[s.labelChipText, {color: labelMeta.color}]}>{labelMeta.text}</Text>
            </View>
          )}
          <View style={s.spacer} />
          <Text style={s.when}>{draftWhen(draft.savedAt)}</Text>
        </View>

        {/* Body */}
        {kind === 'article' && <Text style={s.title}>{draft.title.trim()}</Text>}
        {snippet ? (
          <Text style={s.snip} numberOfLines={2}>{snippet}</Text>
        ) : (
          <Text style={[s.snip, s.snipEmpty]} numberOfLines={2}>Nothing written yet.</Text>
        )}
        {draft.tags.length > 0 && (
          <View style={s.tagsRow}>
            {draft.tags.map((t, i) => (
              <React.Fragment key={t}>
                {i > 0 && <Text style={s.tagDot}>·</Text>}
                <Text style={s.tag}>{t}</Text>
              </React.Fragment>
            ))}
          </View>
        )}

        {/* Footer: status dot + message · count · ⋯ */}
        <View style={s.foot}>
          <View
            style={[
              s.statusDot,
              {backgroundColor: status.level === 'ok' ? colors.success : colors.warning},
            ]}
          />
          <Text style={s.statusText}>{status.message}</Text>
          <Text style={s.count}> · {draftCountLabel(draft)}</Text>
          <View style={s.spacer} />
          <Pressable
            style={s.moreBtn}
            onPress={onMore}
            hitSlop={8}
            accessibilityLabel="Draft actions">
            <Text style={s.moreText}>⋯</Text>
          </Pressable>
        </View>
      </Pressable>
    </Animated.View>
  );
}

// ── Styles (transcribed from the design reference) ───────────────────────────

const s = StyleSheet.create({
  page: {flex: 1, backgroundColor: colors.bg},

  topbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  topbarBtn: {fontSize: 16, fontWeight: '400', color: colors.accent},
  topbarNew: {fontWeight: '600'},
  topbarTitle: {fontSize: 16, fontWeight: '600', color: colors.textPrimary},

  subhead: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 8,
    paddingHorizontal: 16,
    paddingTop: 2,
    paddingBottom: 10,
  },
  h1: {fontSize: 28, fontWeight: '800', color: colors.textPrimary, letterSpacing: -0.3},
  saved: {fontSize: 13, fontWeight: '400', color: colors.textMuted},

  filters: {
    flexDirection: 'row',
    gap: 8,
    paddingLeft: 16,
    paddingRight: 16,
    paddingTop: 4,
    paddingBottom: 12,
  },
  fchip: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: 'transparent',
    borderRadius: 999,
    paddingHorizontal: 15,
    paddingVertical: 8,
  },
  fchipActive: {backgroundColor: colors.accent},
  fchipText: {fontSize: 13, fontWeight: '600', color: colors.textSecondary},
  fchipTextActive: {color: colors.onAccent},

  scroll: {flex: 1},
  scrollContent: {paddingHorizontal: 14, paddingBottom: 40},

  groupH: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.9,
    color: colors.textMuted,
    paddingTop: 16,
    paddingBottom: 9,
    paddingHorizontal: 4,
  },
  groupHFirst: {paddingTop: 6},

  card: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 15,
    paddingTop: 14,
    paddingHorizontal: 15,
    paddingBottom: 13,
    marginBottom: 10,
  },
  cardPressed: {transform: [{scale: 0.992}], borderColor: colors.borderLight},
  cardTop: {flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 8},
  kindEyebrow: {fontSize: 10, fontWeight: '700', letterSpacing: 0.7, color: colors.textMuted},
  chanChip: {flexDirection: 'row', alignItems: 'center', gap: 5, flexShrink: 1},
  chanName: {fontSize: 12, fontWeight: '600', color: colors.textSecondary, flexShrink: 1},
  labelChip: {borderRadius: 6, paddingHorizontal: 8, paddingVertical: 3},
  labelChipText: {fontSize: 10, fontWeight: '700', letterSpacing: 0.5},
  spacer: {flex: 1},
  when: {fontSize: 12, fontWeight: '400', color: colors.textMuted},

  title: {
    fontSize: 16.5,
    fontWeight: '700',
    lineHeight: 21,
    letterSpacing: -0.16,
    color: colors.textPrimary,
    marginBottom: 4,
  },
  snip: {fontSize: 13.5, fontWeight: '400', lineHeight: 20, color: colors.textSecondary},
  snipEmpty: {fontStyle: 'italic', color: colors.textMuted},
  tagsRow: {flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', marginTop: 9},
  tag: {fontSize: 12, fontWeight: '500', color: colors.textMuted},
  tagDot: {fontSize: 12, color: colors.textMuted, opacity: 0.55, marginHorizontal: 7},

  foot: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 12,
    paddingTop: 11,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  statusDot: {width: 7, height: 7, borderRadius: 4, marginRight: 7},
  statusText: {fontSize: 12.5, fontWeight: '600', color: colors.textSecondary},
  count: {fontSize: 12, fontWeight: '400', color: colors.textMuted, fontVariant: ['tabular-nums']},
  moreBtn: {width: 32, height: 32, borderRadius: 8, alignItems: 'center', justifyContent: 'center'},
  moreText: {fontSize: 19, color: colors.textMuted, lineHeight: 22},

  empty: {alignItems: 'center', paddingVertical: 60, paddingHorizontal: 30},
  emptyGlyph: {fontSize: 30, color: colors.textMuted, marginBottom: 10},
  emptyTitle: {fontSize: 15, fontWeight: '600', color: colors.textSecondary, marginBottom: 4},
  emptySub: {fontSize: 13, fontWeight: '400', lineHeight: 19.5, color: colors.textMuted, textAlign: 'center'},

  toast: {
    position: 'absolute',
    left: 16,
    right: 16,
    bottom: 24,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.surfaceHover,
    borderWidth: 1,
    borderColor: colors.borderLight,
    borderRadius: 12,
    paddingVertical: 13,
    paddingHorizontal: 16,
    shadowColor: '#000',
    shadowOffset: {width: 0, height: 10},
    shadowOpacity: 0.5,
    shadowRadius: 30,
    elevation: 8,
  },
  toastText: {fontSize: 14, fontWeight: '400', color: colors.textPrimary},
  toastUndo: {fontSize: 14, fontWeight: '700', color: colors.accent},

  scrim: {flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end'},
  sheetWrap: {paddingHorizontal: 8, paddingBottom: 8},
  sheetCard: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderLight,
    borderRadius: 16,
    overflow: 'hidden',
  },
  sheetPeek: {paddingHorizontal: 16, paddingTop: 14, paddingBottom: 12},
  sheetPeekKind: {fontSize: 12, fontWeight: '400', color: colors.textMuted},
  sheetPeekTitle: {fontSize: 15, fontWeight: '600', color: colors.textPrimary, marginTop: 2},
  sheetAct: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 15,
    paddingHorizontal: 16,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  sheetGlyph: {width: 22, marginRight: 10, fontSize: 16, color: colors.textSecondary, textAlign: 'center'},
  sheetActText: {fontSize: 16, fontWeight: '500', color: colors.textPrimary},
  sheetDanger: {color: colors.danger},
  sheetCancel: {
    marginTop: 8,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderLight,
    borderRadius: 16,
    paddingVertical: 15,
    alignItems: 'center',
  },
  sheetCancelText: {fontSize: 16, fontWeight: '700', color: colors.accent},
});
