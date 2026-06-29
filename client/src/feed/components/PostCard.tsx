/**
 * PostCard — one feed card. Presentational only.
 *
 * Body is clamped to 2 lines; tapping opens the full thread.
 * Voting UI lives in the thread view — score is display-only on the card.
 */
import React, {useState} from 'react';
import {Modal, Pressable, StyleSheet, Text, View} from 'react-native';
import Clipboard from '@react-native-clipboard/clipboard';
import Svg, {Defs, LinearGradient as SvgLinearGradient, Rect, Stop} from 'react-native-svg';
import type {FeedItem} from '../feed';
import type {VoteDirection} from '../voting';
import type {SendStatus} from '../../nostr/outbox';
import {colors, radius, space, type as typeScale, weight} from '../../ui/theme';
import {GradientAvatar} from '../../ui/GradientAvatar';
import {RichText} from './RichText';
import {SendProgress} from './SendProgress';
import {LABEL_META, POST_LABELS, type PostLabel} from '../labels';
import {PollCard} from './PollCard';
import {VoicePlayer} from './VoicePlayer';

function shortNpub(npub: string): string {
  return npub.length > 16 ? `${npub.slice(0, 8)}…${npub.slice(-4)}` : npub;
}

function relTime(ts: number): string {
  const diff = Math.floor(Date.now() / 1000) - ts;
  if (diff < 60) return 'now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h`;
  if (diff < 2592000) return `${Math.floor(diff / 86400)}d`;
  return `${Math.floor(diff / 2592000)}mo`;
}

export interface PostCardProps {
  item: FeedItem;
  /** Zero-based position in the current feed. */
  feedIndex?: number;
  /** Optimistic delivery status (drives the progress ring). */
  status?: SendStatus;
  /** Kept for prop compat; voting UI lives in thread view, not the card. */
  onVote?: (direction: VoteDirection) => void;
  onPress?: () => void;
  onRetry?: () => void;
  onCancel?: () => void;
  onAuthorPress?: () => void;
  onVotePoll?: (optionIds: string[]) => void;
  onLookupEvent?: (id: string) => import('../../ui/NostrLinkPreview').NostrEventSummary | null;
  onOpenNostrPost?: (id: string) => void;
  moderator?: {
    hidden?: boolean;
    locked?: boolean;
    pinned?: boolean;
    onHide?: () => void;
    onRestore?: () => void;
    onHideUser?: () => void;
    onLockThread?: () => void;
    onRetag?: (label: PostLabel) => void;
    onPin?: () => void;
  };
  isBookmarked?: boolean;
  onToggleBookmark?: () => void;
  onReportPost?: () => void;
}

export const PostCard = React.memo(function PostCard({
  item,
  status,
  onPress,
  onRetry,
  onCancel,
  onAuthorPress,
  onVotePoll,
  onLookupEvent,
  onOpenNostrPost,
  moderator,
  isBookmarked,
  onToggleBookmark,
  onReportPost,
}: PostCardProps): React.JSX.Element {
  const labelMeta = item.label ? LABEL_META[item.label] : null;
  const [menuOpen, setMenuOpen] = useState(false);
  const [retagOpen, setRetagOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [cwRevealed, setCwRevealed] = useState(false);

  const copyLink = (): void => {
    const uri = item.identifier.startsWith('nostr:') ? item.identifier : `nostr:${item.identifier}`;
    Clipboard.setString(uri);
    setCopied(true);
    setMenuOpen(false);
    setTimeout(() => setCopied(false), 2000);
  };

  const scoreText = item.score > 0 ? `+${item.score}` : `${item.score}`;

  return (
    <Pressable style={s.card} onPress={onPress} android_ripple={{color: '#ffffff08'}}>
      {/* Author row: small dot + name + npub */}
      <View style={s.headerRow}>
        <Pressable onPress={onAuthorPress} hitSlop={8} style={s.authorBlock}>
          <GradientAvatar gradient={item.authorGradient} seed={item.author} size={20} />
          <View style={s.authorTextRow}>
            {item.authorName ? (
              <Text style={s.authorName} numberOfLines={1}>{item.authorName}</Text>
            ) : null}
            <Text style={s.authorNpub} numberOfLines={1}>{shortNpub(item.author)}</Text>
          </View>
        </Pressable>
        <SendProgress status={status} onRetry={onRetry} onCancel={onCancel} />
      </View>

      {/* Title + summary */}
      {item.title ? <Text style={s.title}>{item.title}</Text> : null}
      {item.summary ? <Text style={s.summary}>{item.summary}</Text> : null}

      {/* Body: voice / poll / rich text (2-line clamp) */}
      {item.contentWarning && !cwRevealed ? (
        <Pressable style={s.cwBanner} onPress={() => setCwRevealed(true)}>
          <Text style={s.cwLabel}>⚠ Content warning{item.contentWarning ? `: ${item.contentWarning}` : ''}</Text>
          <Text style={s.cwTap}>Tap to reveal</Text>
        </Pressable>
      ) : item.voice ? (
        <VoicePlayer voice={item.voice} />
      ) : item.poll ? (
        <PollCard question={item.content} poll={item.poll} onVote={onVotePoll} />
      ) : (
        <RichText
          style={s.content}
          numberOfLines={2}
          content={item.content}
          imageMetas={item.images}
          onLookupEvent={onLookupEvent}
          onOpenNostrPost={onOpenNostrPost}
        />
      )}

      {/* Tags */}
      {item.tags.length > 0 && (
        <View style={s.tagRow}>
          {item.tags.map(tag => (
            <Text key={tag} style={s.tag}>{`#${tag}`}</Text>
          ))}
        </View>
      )}

      {/* Footer: score · ideas · time | label + menu */}
      <View style={s.footer}>
        <Text style={[s.score, item.score > 0 ? s.scorePositive : s.scoreMuted]}>{scoreText}</Text>
        <Text style={s.sep}>·</Text>
        <Text style={s.ideas}>
          {'💬 '}
          {item.commentCount != null ? `${item.commentCount} ideas` : 'ideas'}
        </Text>
        <Text style={s.sep}>·</Text>
        <Text style={s.time}>{relTime(item.createdAt)}</Text>
        <View style={s.footerRight}>
          {labelMeta && (
            <View style={[s.labelBadge, {backgroundColor: labelMeta.bg}]}>
              <Text style={[s.labelText, {color: labelMeta.color}]}>{labelMeta.text}</Text>
            </View>
          )}
          <Pressable style={s.menuBtn} onPress={() => setMenuOpen(true)} hitSlop={8}>
            <Text style={s.menuDots}>{copied ? '✓' : '⋯'}</Text>
          </Pressable>
        </View>
      </View>

      {/* Gradient accent bar at bottom edge */}
      <View style={s.scoreBar}>
        <Svg width="100%" height={3}>
          <Defs>
            <SvgLinearGradient id="pcsg" x1="0" y1="0" x2="1" y2="0">
              <Stop offset="0%" stopColor={colors.accent} />
              <Stop offset="100%" stopColor="#9b6bfc" />
            </SvgLinearGradient>
          </Defs>
          <Rect x="0" y="0" width="100%" height={3} fill="url(#pcsg)" />
        </Svg>
      </View>

      {/* 3-dot action menu */}
      <Modal visible={menuOpen} transparent animationType="fade" onRequestClose={() => setMenuOpen(false)}>
        <Pressable style={s.menuOverlay} onPress={() => setMenuOpen(false)}>
          <View style={s.menuSheet}>
            <Pressable style={s.menuItem} onPress={copyLink}>
              <Text style={s.menuItemText}>Copy link</Text>
            </Pressable>
            {onToggleBookmark && (
              <Pressable
                style={s.menuItem}
                onPress={() => { setMenuOpen(false); onToggleBookmark(); }}>
                <Text style={s.menuItemText}>{isBookmarked ? 'Remove bookmark' : 'Bookmark'}</Text>
              </Pressable>
            )}
            {onReportPost && (
              <Pressable
                style={s.menuItem}
                onPress={() => { setMenuOpen(false); onReportPost(); }}>
                <Text style={[s.menuItemText, s.menuDanger]}>Report to organizers</Text>
              </Pressable>
            )}
            {moderator && (moderator.hidden ? (
              <Pressable
                style={s.menuItem}
                onPress={() => { setMenuOpen(false); moderator.onRestore?.(); }}>
                <Text style={s.menuItemText}>Restore post</Text>
              </Pressable>
            ) : (
              <Pressable
                style={s.menuItem}
                onPress={() => { setMenuOpen(false); moderator.onHide?.(); }}>
                <Text style={[s.menuItemText, s.menuDanger]}>Hide post</Text>
              </Pressable>
            ))}
            {moderator?.onHideUser && (
              <Pressable
                style={s.menuItem}
                onPress={() => { setMenuOpen(false); moderator.onHideUser?.(); }}>
                <Text style={[s.menuItemText, s.menuDanger]}>Hide this user</Text>
              </Pressable>
            )}
            {moderator?.onLockThread && (
              <Pressable
                style={s.menuItem}
                onPress={() => { setMenuOpen(false); moderator.onLockThread?.(); }}>
                <Text style={s.menuItemText}>{moderator.locked ? '🔓 Unlock thread' : '🔒 Lock thread'}</Text>
              </Pressable>
            )}
            {moderator?.onRetag && (
              <Pressable
                style={s.menuItem}
                onPress={() => { setMenuOpen(false); setRetagOpen(true); }}>
                <Text style={s.menuItemText}>🏷️ Re-tag…</Text>
              </Pressable>
            )}
            {moderator?.onPin && (
              <Pressable
                style={s.menuItem}
                onPress={() => { setMenuOpen(false); moderator.onPin?.(); }}>
                <Text style={s.menuItemText}>{moderator.pinned ? '📌 Unpin from top' : '📌 Pin to top'}</Text>
              </Pressable>
            )}
          </View>
        </Pressable>
      </Modal>

      {/* Re-tag sheet */}
      <Modal visible={retagOpen} transparent animationType="fade" onRequestClose={() => setRetagOpen(false)}>
        <Pressable style={s.menuOverlay} onPress={() => setRetagOpen(false)}>
          <View style={s.retagSheet}>
            <Text style={s.retagTitle}>Re-tag this post</Text>
            <View style={s.retagChips}>
              {POST_LABELS.map(label => {
                const meta = LABEL_META[label];
                return (
                  <Pressable
                    key={label}
                    style={[s.retagChip, {backgroundColor: meta.bg}]}
                    onPress={() => { setRetagOpen(false); moderator?.onRetag?.(label); }}>
                    <Text style={[s.retagChipText, {color: meta.color}]}>{meta.text}</Text>
                  </Pressable>
                );
              })}
            </View>
          </View>
        </Pressable>
      </Modal>
    </Pressable>
  );
}, (prev, next) =>
  prev.item === next.item &&
  prev.status === next.status &&
  (prev.moderator != null) === (next.moderator != null) &&
  prev.moderator?.hidden === next.moderator?.hidden &&
  prev.moderator?.locked === next.moderator?.locked &&
  prev.moderator?.pinned === next.moderator?.pinned &&
  prev.isBookmarked === next.isBookmarked &&
  prev.item.contentWarning === next.item.contentWarning);

const s = StyleSheet.create({
  card: {
    paddingHorizontal: 14,
    paddingVertical: 13,
    paddingBottom: 16,
    marginVertical: 4,
    marginHorizontal: 14,
    borderRadius: 12,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: 'hidden',
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  authorBlock: {flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1, minWidth: 0},
  authorTextRow: {flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1, minWidth: 0},
  authorName: {fontSize: 14, color: colors.textPrimary, fontWeight: weight.semibold, flexShrink: 1},
  authorNpub: {fontSize: 13, color: colors.link, fontFamily: 'monospace', flexShrink: 1},
  title: {
    fontSize: 17,
    fontWeight: weight.bold,
    color: colors.textPrimary,
    marginBottom: space.sm,
    lineHeight: 24,
  },
  summary: {fontSize: typeScale.label, color: colors.textSecondary, fontStyle: 'italic', marginBottom: 4},
  content: {fontSize: 14, color: colors.textSecondary, lineHeight: 21},
  cwBanner: {
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderRadius: 8,
    backgroundColor: colors.surfaceAlt,
    borderLeftWidth: 3,
    borderLeftColor: colors.warning,
  },
  cwLabel: {fontSize: 13, fontWeight: '600' as const, color: colors.textSecondary},
  cwTap: {fontSize: 11.5, color: colors.textMuted, marginTop: 2},
  tagRow: {flexDirection: 'row', flexWrap: 'wrap', marginTop: 8, gap: 6},
  tag: {
    fontSize: typeScale.micro,
    color: colors.link,
    backgroundColor: colors.tagBg,
    paddingHorizontal: space.sm,
    paddingVertical: 2,
    borderRadius: radius.pill,
  },
  footer: {flexDirection: 'row', alignItems: 'center', marginTop: 10, gap: 5},
  score: {fontSize: 13, fontWeight: weight.semibold},
  scorePositive: {color: colors.accent},
  scoreMuted: {color: colors.textMuted},
  sep: {fontSize: 12, color: colors.textMuted},
  ideas: {fontSize: 13, color: colors.textMuted},
  time: {fontSize: 13, color: colors.textMuted},
  footerRight: {flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 6},
  labelBadge: {borderRadius: radius.pill, paddingHorizontal: 7, paddingVertical: 3},
  labelText: {fontSize: 11, fontWeight: weight.bold, letterSpacing: 0.6},
  menuBtn: {paddingHorizontal: 4},
  menuDots: {fontSize: typeScale.body, color: colors.textMuted, letterSpacing: 1},
  scoreBar: {position: 'absolute', bottom: 0, left: 0, right: 0, height: 3},
  menuOverlay: {flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center', alignItems: 'center'},
  menuSheet: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    paddingVertical: space.sm,
    minWidth: 180,
    overflow: 'hidden',
  },
  menuItem: {paddingHorizontal: space.lg, paddingVertical: space.md},
  menuItemText: {color: colors.textPrimary, fontSize: typeScale.body},
  menuDanger: {color: colors.danger},
  retagSheet: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    paddingVertical: space.lg,
    paddingHorizontal: space.lg,
    minWidth: 220,
  },
  retagTitle: {
    color: colors.textSecondary,
    fontSize: typeScale.label,
    fontWeight: weight.semibold,
    marginBottom: space.md,
    textAlign: 'center',
  },
  retagChips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: space.sm,
    justifyContent: 'center',
  },
  retagChip: {
    borderRadius: radius.pill,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
  },
  retagChipText: {
    fontSize: typeScale.micro,
    fontWeight: weight.bold,
    letterSpacing: 0.6,
  },
});
