/**
 * ModeratorConsole — the moderator-only control surface.
 *
 * This UI exists ONLY for users the organizer has assigned as moderators: the parent renders it
 * solely when `snapshot.isModerator` is true (the organizer-signed `stiq:moderators` roster), and
 * every action here is additionally gated by the moderator's granted `scopes` (`stiq:permissions`).
 * Authority is enforced end-to-end regardless of UI — the relay and the client feed filter ignore
 * moderation events from anyone outside the roster — so this console is a convenience surface over
 * authority that already lives in the data model, never a back door to it.
 *
 * Two work queues:
 *   • Reports — member reports awaiting review. Uphold (remove, reason-gated), ban the author, or
 *     dismiss (a local "reviewed, no action" that re-surfaces only if the item is reported again).
 *   • Bans — currently-banned members, with one-tap lift.
 *
 * Removing/banning hand off to the app-level RemovalSheet / BanSheet (reason + message capture);
 * restoring past removals lives in the Moderation Log (reachable from the same tab).
 */
import React, {useEffect, useMemo, useState} from 'react';
import {Modal, Pressable, ScrollView, StyleSheet, Text, View} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {safeNpubEncode} from '../../util/npub';
import {GradientDot} from '../../ui/GradientDot';
import {colors} from '../../ui/theme';
import type {GradientSpec} from '../../media/gradient';
import type {ModScope} from '../organizerConfig';
import type {PendingReport} from '../queue';
import type {BannedMember} from '../bans';

const DISMISSED_KEY = 'stiq_mod_dismissed_reports';

export interface ModeratorConsoleProps {
  visible: boolean;
  onClose: () => void;
  /** Scopes the organizer granted this moderator (drives per-action gating). */
  scopes: readonly ModScope[];
  /** Member reports awaiting review (computed by the runtime; newest/most-reported first). */
  reports: PendingReport[];
  /** Currently-banned members (active bans, newest first). */
  bans: BannedMember[];
  /** Resolve a peer's display name + gradient identity. */
  getProfile?: (pubkey: string) => {name?: string; gradient?: GradientSpec | null} | undefined;
  /** Uphold a report → app opens the reason picker, then hides the target. */
  onUphold: (targetId: string, targetType: 'post' | 'comment', authorPubkey?: string) => void;
  /** Ban the author of a reported item → app opens the ban sheet. */
  onBan: (pubkey: string) => void;
  /** Lift an active ban. */
  onUnban: (pubkey: string) => void;
  /** Open the reported post/comment in context (optional). */
  onViewPost?: (targetId: string) => void;
  /** Per-action rate-limit message (null = free to act), e.g. checkModLimit('ban'). */
  checkLimit?: (action: string) => string | null;
}

const SCOPE_LABELS: Record<ModScope, string> = {
  'hide-post': 'Remove posts',
  'hide-comment': 'Remove comments',
  ban: 'Ban members',
  retag: 'Re-tag',
  pin: 'Pin',
  lock: 'Lock threads',
  restore: 'Restore',
};

function shortNpub(npub: string): string {
  return npub.length > 16 ? `${npub.slice(0, 12)}…${npub.slice(-4)}` : npub;
}

/** Relative age, design-style: "now" / "25m" / "3h" / "2d". */
function relTime(tsSeconds: number, nowMs: number): string {
  const mins = Math.max(0, Math.round((nowMs / 1000 - tsSeconds) / 60));
  if (mins < 1) return 'now';
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  return `${Math.floor(hrs / 24)}d`;
}

type ConsoleTab = 'reports' | 'bans';

export function ModeratorConsole({
  visible,
  onClose,
  scopes,
  reports,
  bans,
  getProfile,
  onUphold,
  onBan,
  onUnban,
  onViewPost,
  checkLimit,
}: ModeratorConsoleProps): React.JSX.Element {
  const [tab, setTab] = useState<ConsoleTab>('reports');
  // Locally-dismissed reports: target id → the unix-seconds at which this moderator dismissed it.
  // A dismissal sticks until a NEWER report on the same target arrives (latestAt > dismissedAt),
  // so "reviewed, no action" doesn't bury a freshly re-reported item.
  const [dismissed, setDismissed] = useState<Record<string, number>>({});
  useEffect(() => {
    void AsyncStorage.getItem(DISMISSED_KEY).then(raw => {
      if (!raw) return;
      try {
        const parsed = JSON.parse(raw) as Record<string, number>;
        if (parsed && typeof parsed === 'object') setDismissed(parsed);
      } catch {
        /* ignore malformed */
      }
    });
  }, []);

  // One "now" per open so every relative time is consistent and stable across re-renders.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const nowMs = useMemo(() => Date.now(), [visible, reports, bans]);

  const can = (scope: ModScope): boolean => scopes.includes(scope);
  const limitFor = (action: string): string | null => checkLimit?.(action) ?? null;

  const visibleReports = useMemo(
    () => reports.filter(r => (dismissed[r.targetId] ?? 0) < r.latestAt),
    [reports, dismissed],
  );

  const nameFor = (pubkey: string | undefined): string => {
    if (!pubkey) return 'a member';
    return getProfile?.(pubkey)?.name?.trim() || shortNpub(safeNpubEncode(pubkey));
  };

  const dismiss = (targetId: string): void => {
    setDismissed(prev => {
      const next = {...prev, [targetId]: Math.floor(Date.now() / 1000)};
      void AsyncStorage.setItem(DISMISSED_KEY, JSON.stringify(next));
      return next;
    });
  };

  const grantedScopes = useMemo(
    () => (Object.keys(SCOPE_LABELS) as ModScope[]).filter(s => scopes.includes(s)),
    [scopes],
  );

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={s.root}>
        {/* header */}
        <View style={s.topbar}>
          <Text style={s.topTitle}>Moderator</Text>
          <View style={s.flex1} />
          <Pressable onPress={onClose} hitSlop={10} accessibilityLabel="Close moderator console">
            <Text style={s.done}>Done</Text>
          </Pressable>
        </View>

        <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={s.scroll}>
          {/* access — reinforces that authority is organizer-granted */}
          <View style={s.accessCard}>
            <View style={s.accessHeadRow}>
              <Text style={s.accessGlyph}>🛡️</Text>
              <View style={s.flex1}>
                <Text style={s.accessTitle}>You are a moderator</Text>
                <Text style={s.accessSub}>Assigned by the organizer · {grantedScopes.length} permission{grantedScopes.length === 1 ? '' : 's'}</Text>
              </View>
            </View>
            {grantedScopes.length > 0 ? (
              <View style={s.scopeRow}>
                {grantedScopes.map(sc => (
                  <View key={sc} style={s.scopePill}>
                    <Text style={s.scopePillText}>{SCOPE_LABELS[sc]}</Text>
                  </View>
                ))}
              </View>
            ) : (
              <Text style={s.accessNone}>The organizer hasn’t granted you any actions yet.</Text>
            )}
          </View>

          {/* segmented tabs */}
          <View style={s.segment}>
            <Pressable
              onPress={() => setTab('reports')}
              style={[s.segBtn, tab === 'reports' ? s.segActive : s.segInactive]}
              accessibilityState={{selected: tab === 'reports'}}>
              <Text style={[s.segText, tab === 'reports' ? s.segTextActive : s.segTextInactive]}>
                Reports{visibleReports.length ? ` · ${visibleReports.length}` : ''}
              </Text>
            </Pressable>
            <Pressable
              onPress={() => setTab('bans')}
              style={[s.segBtn, tab === 'bans' ? s.segActive : s.segInactive]}
              accessibilityState={{selected: tab === 'bans'}}>
              <Text style={[s.segText, tab === 'bans' ? s.segTextActive : s.segTextInactive]}>
                Bans{bans.length ? ` · ${bans.length}` : ''}
              </Text>
            </Pressable>
          </View>

          {tab === 'reports' ? (
            visibleReports.length === 0 ? (
              <Text style={s.empty}>No reports awaiting review.</Text>
            ) : (
              <View style={s.list}>
                {visibleReports.map(r => {
                  const hideScope: ModScope = r.targetType === 'comment' ? 'hide-comment' : 'hide-post';
                  const hideLimit = can(hideScope) ? limitFor('hide') : null;
                  const banLimit = can('ban') ? limitFor('ban') : null;
                  return (
                    <View key={r.targetId} style={s.card}>
                      <View style={s.cardTop}>
                        <GradientDot size={22} gradient={getProfile?.(r.authorPubkey ?? '')?.gradient} seed={r.authorPubkey ?? r.targetId} />
                        <Text style={s.cardName} numberOfLines={1}>{nameFor(r.authorPubkey)}</Text>
                        <View style={s.flex1} />
                        {r.thresholdReached && (
                          <View style={s.threshPill}>
                            <Text style={s.threshText}>THRESHOLD</Text>
                          </View>
                        )}
                        <Text style={s.cardAt}>{relTime(r.latestAt, nowMs)}</Text>
                      </View>

                      <View style={s.countRow}>
                        <Text style={s.countText}>
                          {r.reporterCount} report{r.reporterCount === 1 ? '' : 's'} · {r.targetType}
                        </Text>
                      </View>

                      <Text style={s.snippet} numberOfLines={3}>
                        {r.snippet || 'Reported content isn’t cached on this device.'}
                      </Text>

                      {r.reasons.length > 0 && (
                        <View style={s.reasonRow}>
                          {r.reasons.map(rc => (
                            <View key={rc.id} style={s.reasonChip}>
                              <View style={[s.reasonDot, {backgroundColor: rc.color}]} />
                              <Text style={s.reasonText}>{rc.name}</Text>
                            </View>
                          ))}
                        </View>
                      )}

                      {r.notes.length > 0 && (
                        <Text style={s.note} numberOfLines={2}>“{r.notes[0]}”</Text>
                      )}

                      <View style={s.actionRow}>
                        {!!r.snippet && onViewPost && (
                          <Pressable style={s.ghostBtn} onPress={() => onViewPost(r.targetId)}>
                            <Text style={s.ghostText}>View</Text>
                          </Pressable>
                        )}
                        <Pressable style={s.ghostBtn} onPress={() => dismiss(r.targetId)}>
                          <Text style={s.ghostText}>Dismiss</Text>
                        </Pressable>
                        <View style={s.flex1} />
                        {can('ban') && r.authorPubkey && (
                          <Pressable
                            style={[s.warnBtn, banLimit && s.btnDisabled]}
                            disabled={!!banLimit}
                            onPress={() => onBan(r.authorPubkey as string)}>
                            <Text style={s.warnText}>Ban author</Text>
                          </Pressable>
                        )}
                        {can(hideScope) && (
                          <Pressable
                            style={[s.dangerBtn, hideLimit && s.btnDisabled]}
                            disabled={!!hideLimit}
                            onPress={() => onUphold(r.targetId, r.targetType, r.authorPubkey)}>
                            <Text style={s.dangerText}>Remove</Text>
                          </Pressable>
                        )}
                      </View>
                      {(hideLimit || banLimit) && (
                        <Text style={s.limitNote}>{hideLimit || banLimit}</Text>
                      )}
                      {!can(hideScope) && !can('ban') && (
                        <Text style={s.limitNote}>Removing this needs a permission you don’t have. You can still dismiss it.</Text>
                      )}
                    </View>
                  );
                })}
              </View>
            )
          ) : bans.length === 0 ? (
            <Text style={s.empty}>No members are banned.</Text>
          ) : (
            <View style={s.list}>
              {bans.map(b => {
                const unbanLimit = can('ban') ? limitFor('unban') : null;
                return (
                  <View key={b.pubkey} style={s.card}>
                    <View style={s.cardTop}>
                      <GradientDot size={22} gradient={getProfile?.(b.pubkey)?.gradient} seed={b.pubkey} />
                      <Text style={s.cardName} numberOfLines={1}>{nameFor(b.pubkey)}</Text>
                      <View style={s.flex1} />
                      <Text style={s.cardAt}>{relTime(b.since, nowMs)}</Text>
                    </View>
                    <Text style={s.banMeta}>
                      {b.until ? `Temporary · lifts ${relTime(b.until, nowMs)} from now` : 'Permanent'}
                    </Text>
                    {!!b.message && <Text style={s.snippet} numberOfLines={3}>“{b.message}”</Text>}
                    <View style={s.actionRow}>
                      <View style={s.flex1} />
                      {can('ban') ? (
                        <Pressable
                          style={[s.ghostBtn, unbanLimit && s.btnDisabled]}
                          disabled={!!unbanLimit}
                          onPress={() => onUnban(b.pubkey)}>
                          <Text style={s.ghostText}>Lift ban</Text>
                        </Pressable>
                      ) : (
                        <Text style={s.limitNote}>Managing bans isn’t in your permissions.</Text>
                      )}
                    </View>
                    {unbanLimit && <Text style={s.limitNote}>{unbanLimit}</Text>}
                  </View>
                );
              })}
            </View>
          )}

          <Text style={s.footer}>
            🔒 Moderation is append-only and attributed. To review or restore past removals, open the Moderation Log.
          </Text>
        </ScrollView>
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  flex1: {flex: 1},
  topbar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  topTitle: {fontSize: 18, fontWeight: '700', color: colors.textPrimary},
  done: {fontSize: 15, fontWeight: '600', color: colors.accent},
  scroll: {paddingBottom: 40},

  // access card
  accessCard: {
    margin: 14,
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    padding: 14,
  },
  accessHeadRow: {flexDirection: 'row', alignItems: 'center', gap: 11},
  accessGlyph: {fontSize: 22},
  accessTitle: {fontSize: 16, fontWeight: '700', color: colors.textPrimary},
  accessSub: {fontSize: 12, color: colors.textMuted, marginTop: 2},
  accessNone: {fontSize: 12.5, color: colors.textMuted, marginTop: 10},
  scopeRow: {flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 12},
  scopePill: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderLight,
    borderRadius: 999,
    paddingVertical: 3,
    paddingHorizontal: 9,
  },
  scopePillText: {fontSize: 11.5, color: colors.textSecondary, fontWeight: '600'},

  // segmented tabs
  segment: {flexDirection: 'row', gap: 8, paddingHorizontal: 14, paddingBottom: 12},
  segBtn: {flex: 1, borderRadius: 999, borderWidth: 1, paddingVertical: 8, alignItems: 'center'},
  segActive: {backgroundColor: colors.accent, borderColor: colors.accent},
  segInactive: {backgroundColor: 'transparent', borderColor: colors.borderLight},
  segText: {fontSize: 13, fontWeight: '600'},
  segTextActive: {color: '#ffffff'},
  segTextInactive: {color: colors.textSecondary},

  list: {paddingHorizontal: 14, gap: 10},
  empty: {textAlign: 'center', color: colors.textMuted, fontSize: 14, paddingVertical: 36, paddingHorizontal: 24},

  card: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    padding: 13,
  },
  cardTop: {flexDirection: 'row', alignItems: 'center', gap: 8},
  cardName: {fontSize: 13.5, fontWeight: '600', color: colors.textPrimary, flexShrink: 1},
  cardAt: {fontSize: 11.5, color: colors.textMuted},
  threshPill: {backgroundColor: colors.dangerBg, borderRadius: 999, paddingVertical: 2, paddingHorizontal: 8, marginRight: 6},
  threshText: {fontSize: 9.5, fontWeight: '700', letterSpacing: 0.4, color: colors.danger},
  countRow: {marginTop: 7},
  countText: {fontSize: 12, color: colors.textMuted, textTransform: 'capitalize'},
  snippet: {
    borderLeftWidth: 2,
    borderLeftColor: colors.borderLight,
    paddingLeft: 10,
    marginTop: 9,
    fontSize: 13.5,
    color: colors.textSecondary,
    lineHeight: 19,
    fontStyle: 'italic',
  },
  reasonRow: {flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 10},
  reasonChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 999,
    paddingVertical: 3,
    paddingHorizontal: 9,
  },
  reasonDot: {width: 8, height: 8, borderRadius: 4},
  reasonText: {fontSize: 11.5, color: colors.textSecondary},
  note: {marginTop: 9, fontSize: 12.5, color: colors.textMuted, fontStyle: 'italic'},

  actionRow: {flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 13},
  ghostBtn: {borderRadius: 8, borderWidth: 1, borderColor: colors.borderLight, paddingVertical: 7, paddingHorizontal: 12},
  ghostText: {fontSize: 12.5, fontWeight: '600', color: colors.textSecondary},
  warnBtn: {borderRadius: 8, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surfaceAlt, paddingVertical: 7, paddingHorizontal: 12},
  warnText: {fontSize: 12.5, fontWeight: '600', color: colors.textPrimary},
  dangerBtn: {borderRadius: 8, backgroundColor: colors.dangerBg, paddingVertical: 7, paddingHorizontal: 14},
  dangerText: {fontSize: 12.5, fontWeight: '700', color: colors.danger},
  btnDisabled: {opacity: 0.4},
  limitNote: {fontSize: 11.5, color: colors.textMuted, marginTop: 8},
  banMeta: {fontSize: 12.5, color: colors.textSecondary, marginTop: 7, fontWeight: '600'},

  footer: {marginTop: 18, marginHorizontal: 16, fontSize: 12, color: colors.textMuted, lineHeight: 18},
});
