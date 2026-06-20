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
import {Kind} from '../../nostr/events';
import {colors, radius, space, type as typeScale, weight} from '../../ui/theme';

const MAX_BODY_LINES = 6;

export interface PostCardProps {
  item: FeedItem;
  /** Optimistic delivery status: 'pending' while sending, 'failed' if the relay rejected. */
  status?: SendStatus;
  onVote?: (direction: VoteDirection) => void;
  onPress?: () => void;
  onRetry?: () => void;
  onAuthorPress?: () => void;
}

function shortNpub(npub: string): string {
  return npub.length > 16 ? `${npub.slice(0, 12)}…${npub.slice(-4)}` : npub;
}

export function PostCard({item, status, onVote, onPress, onRetry, onAuthorPress}: PostCardProps): React.JSX.Element {
  const isArticle = item.kind === Kind.Article;

  return (
    <Pressable style={s.card} onPress={onPress} android_ripple={{color: '#ffffff08'}}>
      {/* Header: author + article badge + send indicator */}
      <View style={s.headerRow}>
        <Pressable onPress={onAuthorPress} hitSlop={8}>
          <Text style={s.author}>{shortNpub(item.author)}</Text>
        </Pressable>
        <View style={s.headerRight}>
          {isArticle && <View style={s.articleBadge}><Text style={s.articleBadgeText}>ARTICLE</Text></View>}
          <SendIndicator status={status} onRetry={onRetry} />
        </View>
      </View>

      {/* Article title */}
      {item.title ? <Text style={s.title}>{item.title}</Text> : null}

      {/* Body (clamped) */}
      <Text style={s.content} numberOfLines={MAX_BODY_LINES}>{item.content}</Text>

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
          <Text style={s.voteText}>▲ {item.score > 0 ? `+${item.score}` : item.score}</Text>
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

function SendIndicator({
  status,
  onRetry,
}: {
  status?: SendStatus;
  onRetry?: () => void;
}): React.JSX.Element | null {
  if (!status) return null;
  if (status === 'failed') {
    return (
      <Pressable onPress={onRetry} hitSlop={8}>
        <Text style={s.failed}>failed ↻</Text>
      </Pressable>
    );
  }
  return <Text style={s.pending}>sending…</Text>;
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
  pending: {fontSize: typeScale.micro + 1, color: colors.textMuted, fontStyle: 'italic'},
  failed: {fontSize: typeScale.micro + 1, color: colors.danger},
  articleBadge: {
    backgroundColor: colors.tagBg,
    borderRadius: radius.sm,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  articleBadgeText: {
    fontSize: typeScale.micro,
    color: colors.link,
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
  voteBtn: {flexDirection: 'row', alignItems: 'center'},
  voteText: {fontSize: typeScale.label, color: colors.textSecondary, fontWeight: weight.semibold},
  commentCount: {fontSize: typeScale.label, color: colors.textMuted},
});
