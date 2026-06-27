/**
 * PostCard — one feed card. Presentational only.
 *
 * Articles (kind 30023) show a bold title + "ARTICLE" badge.
 * Body is clamped to MAX_BODY_LINES; tapping opens the full post.
 * Optimistic send status shown in the header until relay acknowledges.
 * Images at feedIndex < 10 auto-load; beyond that a tap-to-load card is shown.
 * 3-dot menu copies the shareable NIP-19 identifier to clipboard.
 */
import React, {useState} from 'react';
import {Modal, Pressable, StyleSheet, Text, View} from 'react-native';
import Clipboard from '@react-native-clipboard/clipboard';
import type {FeedItem} from '../feed';
import type {VoteDirection} from '../voting';
import type {SendStatus} from '../../nostr/outbox';
import {colors, radius, space, type as typeScale, weight} from '../../ui/theme';
import {RichText} from './RichText';
import {SendProgress} from './SendProgress';
import {LABEL_META} from '../labels';
import {PollCard} from './PollCard';
import {VoicePlayer} from './VoicePlayer';

const MAX_BODY_LINES = 6;

export interface PostCardProps {
  item: FeedItem;
  /** Zero-based position in the current feed — drives lazy image loading. */
  feedIndex?: number;
  /** Optimistic delivery status (drives the progress ring). */
  status?: SendStatus;
  onVote?: (direction: VoteDirection) => void;
  onPress?: () => void;
  onRetry?: () => void;
  onCancel?: () => void;
  onAuthorPress?: () => void;
  /** Cast/replace a vote on a poll post (NIP-88). */
  onVotePoll?: (optionIds: string[]) => void;
  /** Resolve a quoted post for an inline embed card (NIP-18/27). */
  onLookupEvent?: (id: string) => import('../../ui/NostrLinkPreview').NostrEventSummary | null;
  /** Open a quoted post when its embed is tapped. */
  onOpenNostrPost?: (id: string) => void;
  /** Moderator actions (shown in the ⋯ menu only when the viewer is a moderator). */
  moderator?: {
    /** True when this post is already hidden (show "Restore" instead of "Hide"). */
    hidden?: boolean;
    onHide?: () => void;
    onRestore?: () => void;
    onHideUser?: () => void;
  };
}

function shortNpub(npub: string): string {
  return npub.length > 16 ? `${npub.slice(0, 12)}…${npub.slice(-4)}` : npub;
}

export function PostCard({item, feedIndex = 0, status, onVote, onPress, onRetry, onCancel, onAuthorPress, onVotePoll, onLookupEvent, onOpenNostrPost, moderator}: PostCardProps): React.JSX.Element {
  const labelMeta = item.label ? LABEL_META[item.label] : null;
  const [menuOpen, setMenuOpen] = useState(false);
  const [copied, setCopied] = useState(false);


  const copyLink = (): void => {
    // Copy as a nostr: URI so pasting it into a composer renders an embed card.
    const uri = item.identifier.startsWith('nostr:') ? item.identifier : `nostr:${item.identifier}`;
    Clipboard.setString(uri);
    setCopied(true);
    setMenuOpen(false);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <Pressable style={s.card} onPress={onPress} android_ripple={{color: '#ffffff08'}}>
      {/* Header: author + type label + send indicator + 3-dot menu */}
      <View style={s.headerRow}>
        <Pressable onPress={onAuthorPress} hitSlop={8}>
          {item.authorName ? (
            <View>
              <Text style={s.authorName}>{item.authorName}</Text>
              <Text style={s.authorNpub}>{shortNpub(item.author)}</Text>
            </View>
          ) : (
            <Text style={s.author}>{shortNpub(item.author)}</Text>
          )}
        </Pressable>
        <View style={s.headerRight}>
          {labelMeta && (
            <View style={[s.labelBadge, {backgroundColor: labelMeta.bg}]}>
              <Text style={[s.labelBadgeText, {color: labelMeta.color}]}>{labelMeta.text}</Text>
            </View>
          )}
          <SendProgress status={status} onRetry={onRetry} onCancel={onCancel} />
          <Pressable style={s.menuBtn} onPress={() => setMenuOpen(true)} hitSlop={8}>
            <Text style={s.menuDots}>{copied ? '✓' : '⋯'}</Text>
          </Pressable>
        </View>
      </View>

      {/* Article title + summary */}
      {item.title ? <Text style={s.title}>{item.title}</Text> : null}
      {item.summary ? <Text style={s.summary}>{item.summary}</Text> : null}

      {/* Voice message, poll, or normal body (clamped) */}
      {item.voice ? (
        <VoicePlayer voice={item.voice} />
      ) : item.poll ? (
        <PollCard question={item.content} poll={item.poll} onVote={onVotePoll} />
      ) : (
        <RichText
          style={s.content}
          numberOfLines={MAX_BODY_LINES}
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

      {/* Footer: vote + comment count */}
      <View style={s.footer}>
        <Pressable
          style={s.voteBtn}
          onPress={onVote ? () => onVote('up') : undefined}
          hitSlop={8}>
          <Text style={[s.voteArrow, item.myVote === 'up' && s.voteArrowActive]}>▲</Text>
          <Text style={[s.voteText, item.myVote === 'up' && s.voteTextActive]}>
            {item.score > 0 ? `+${item.score}` : item.score}
          </Text>
        </Pressable>
        {item.commentCount != null && item.commentCount > 0 ? (
          <Text style={s.commentCount}>💬 {item.commentCount}</Text>
        ) : (
          <Text style={s.commentCount}>💬</Text>
        )}
      </View>

      {/* 3-dot action menu */}
      <Modal visible={menuOpen} transparent animationType="fade" onRequestClose={() => setMenuOpen(false)}>
        <Pressable style={s.menuOverlay} onPress={() => setMenuOpen(false)}>
          <View style={s.menuSheet}>
            <Pressable style={s.menuItem} onPress={copyLink}>
              <Text style={s.menuItemText}>Copy link</Text>
            </Pressable>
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
          </View>
        </Pressable>
      </Modal>
    </Pressable>
  );
}

const s = StyleSheet.create({
  card: {
    paddingHorizontal: space.md,
    paddingVertical: space.md,
    marginVertical: 4,
    marginHorizontal: space.md,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: space.xs,
  },
  headerRight: {flexDirection: 'row', alignItems: 'center', gap: space.sm},
  author: {fontSize: typeScale.caption, color: colors.textSecondary},
  authorName: {fontSize: typeScale.label, color: colors.textPrimary, fontWeight: weight.semibold},
  authorNpub: {fontSize: typeScale.micro, color: colors.textMuted},
  labelBadge: {
    borderRadius: radius.sm,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  labelBadgeText: {
    fontSize: typeScale.micro,
    fontWeight: weight.bold,
    letterSpacing: 0.5,
  },
  menuBtn: {paddingHorizontal: 4},
  menuDots: {fontSize: typeScale.body, color: colors.textMuted, letterSpacing: 1},
  title: {
    fontSize: typeScale.subheading,
    fontWeight: weight.bold,
    color: colors.textPrimary,
    marginBottom: space.xs,
  },
  summary: {fontSize: typeScale.label, color: colors.textSecondary, fontStyle: 'italic', marginBottom: space.xs},
  content: {fontSize: typeScale.body, color: colors.textPrimary, lineHeight: 22},
  image: {
    width: '100%',
    height: 180,
    borderRadius: radius.sm,
    marginTop: space.sm,
    backgroundColor: colors.border,
  },
  tagRow: {flexDirection: 'row', flexWrap: 'wrap', marginTop: space.sm, gap: 6},
  tag: {
    fontSize: typeScale.caption,
    color: colors.link,
    backgroundColor: colors.tagBg,
    paddingHorizontal: space.sm,
    paddingVertical: 2,
    borderRadius: radius.pill,
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: space.sm,
  },
  voteBtn: {flexDirection: 'row', alignItems: 'center', gap: 4},
  voteArrow: {fontSize: typeScale.label, color: colors.textSecondary},
  voteArrowActive: {color: colors.accent},
  voteText: {fontSize: typeScale.label, color: colors.textSecondary, fontWeight: weight.semibold},
  voteTextActive: {color: colors.accent},
  commentCount: {fontSize: typeScale.label, color: colors.textMuted},
  // 3-dot menu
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
});
