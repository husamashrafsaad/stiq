/**
 * PostCard — one feed card (picture 2). Presentational only.
 *
 * Articles (kind 30023) show a bold title + "ARTICLE" badge.
 * Body is clamped to MAX_BODY_LINES; tapping the card opens the full post.
 * Optimistic send status shown in the header until relay acknowledges.
 */
import React from 'react';
import {Image, Pressable, StyleSheet, Text, View} from 'react-native';
import type {FeedItem} from '../feed';
import type {VoteDirection} from '../voting';
import type {SendStatus} from '../../nostr/outbox';
import {colors, radius, space, type as typeScale, weight} from '../../ui/theme';
import {RichText} from './RichText';
import {SendProgress} from './SendProgress';
import {LABEL_META} from '../labels';

const MAX_BODY_LINES = 6;

export interface PostCardProps {
  item: FeedItem;
  /** Optimistic delivery status (drives the progress ring). */
  status?: SendStatus;
  onVote?: (direction: VoteDirection) => void;
  onPress?: () => void;
  onRetry?: () => void;
  onCancel?: () => void;
  onAuthorPress?: () => void;
}

function shortNpub(npub: string): string {
  return npub.length > 16 ? `${npub.slice(0, 12)}…${npub.slice(-4)}` : npub;
}

export function PostCard({item, status, onVote, onPress, onRetry, onCancel, onAuthorPress}: PostCardProps): React.JSX.Element {
  const labelMeta = item.label ? LABEL_META[item.label] : null;

  return (
    <Pressable style={s.card} onPress={onPress} android_ripple={{color: '#ffffff08'}}>
      {/* Header: author + type label + send indicator */}
      <View style={s.headerRow}>
        <Pressable onPress={onAuthorPress} hitSlop={8}>
          <Text style={s.author}>{shortNpub(item.author)}</Text>
        </Pressable>
        <View style={s.headerRight}>
          {labelMeta && (
            <View style={[s.labelBadge, {backgroundColor: labelMeta.bg}]}>
              <Text style={[s.labelBadgeText, {color: labelMeta.color}]}>{labelMeta.text}</Text>
            </View>
          )}
          <SendProgress status={status} onRetry={onRetry} onCancel={onCancel} />
        </View>
      </View>

      {/* Article title */}
      {item.title ? <Text style={s.title}>{item.title}</Text> : null}

      {/* Body (clamped) */}
      <RichText style={s.content} numberOfLines={MAX_BODY_LINES} content={item.content} />

      {/* Embedded image */}
      {item.imageUrl ? (
        <Image source={{uri: item.imageUrl}} style={s.image} resizeMode="cover" />
      ) : null}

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
  title: {
    fontSize: typeScale.subheading,
    fontWeight: weight.bold,
    color: colors.textPrimary,
    marginBottom: space.xs,
  },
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
});
