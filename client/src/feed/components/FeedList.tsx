/**
 * FeedList — the main community feed (PLAN.md §2 / Step 12). Renders feed items as cards.
 */
import React, {forwardRef, useCallback, useState} from 'react';
import {FlatList, StyleSheet, Text, View, type NativeScrollEvent, type NativeSyntheticEvent} from 'react-native';
import type {FeedItem} from '../feed';
import type {VoteDirection} from '../voting';
import type {SendStatus} from '../../nostr/outbox';
import {DEFAULT_LABELS, type LabelConfig, type PostLabel} from '../labels';
import {PostCard} from './PostCard';
const PAGE_SIZE = 100;

export interface FeedListProps {
  items: FeedItem[];
  /** Organizer-defined labels for chip rendering + the moderator re-tag picker. */
  labels?: LabelConfig;
  sendStatus?: ReadonlyMap<string, SendStatus>;
  onVote?: (postId: string, authorPubkey: string, direction: VoteDirection) => void;
  onItemPress?: (item: FeedItem) => void;
  onRetry?: (eventId: string) => void;
  onCancel?: (eventId: string) => void;
  onAuthorPress?: (authorPubkey: string) => void;
  onScroll?: (e: NativeSyntheticEvent<NativeScrollEvent>) => void;
  onVotePoll?: (pollId: string, optionIds: string[]) => void;
  onLookupEvent?: (id: string) => import('../../ui/NostrLinkPreview').NostrEventSummary | null;
  onOpenNostrPost?: (id: string) => void;
  isModerator?: boolean;
  onModeratePost?: (postId: string, authorPubkey: string, action: 'hide' | 'hideUser') => void;
  lockedIds?: ReadonlySet<string>;
  pinnedIds?: ReadonlySet<string>;
  onModeratorLock?: (postId: string, authorPubkey: string, lock: boolean) => void;
  onModeratorRetag?: (postId: string, authorPubkey: string, label: PostLabel) => void;
  onModeratorPin?: (postId: string, authorPubkey: string, pin: boolean) => void;
  bookmarkedPostIds?: readonly string[];
  onToggleBookmark?: (postId: string) => void;
  onReportPost?: (postId: string, authorPubkey: string) => void;
  header?: React.ReactElement | null;
  footer?: React.ReactElement | null;
}

export const FeedList = forwardRef<FlatList<FeedItem>, FeedListProps>(function FeedList(
  {items, labels = DEFAULT_LABELS, sendStatus, onVote, onItemPress, onRetry, onCancel, onAuthorPress, onScroll, onVotePoll, onLookupEvent, onOpenNostrPost, isModerator, onModeratePost, lockedIds, pinnedIds, onModeratorLock, onModeratorRetag, onModeratorPin, bookmarkedPostIds, onToggleBookmark, onReportPost, header, footer},
  ref,
): React.JSX.Element {
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const renderItem = useCallback(({item, index}: {item: FeedItem; index: number}) => (
    <PostCard
      item={item}
      labels={labels}
      feedIndex={index}
      status={sendStatus?.get(item.id)}
      onVote={onVote ? dir => onVote(item.id, item.authorPubkey, dir) : undefined}
      onPress={onItemPress ? () => onItemPress(item) : undefined}
      onRetry={onRetry ? () => onRetry(item.id) : undefined}
      onCancel={onCancel ? () => onCancel(item.id) : undefined}
      onAuthorPress={onAuthorPress ? () => onAuthorPress(item.authorPubkey) : undefined}
      onVotePoll={onVotePoll ? optionIds => onVotePoll(item.id, optionIds) : undefined}
      onLookupEvent={onLookupEvent}
      onOpenNostrPost={onOpenNostrPost}
      moderator={
        isModerator
          ? {
              onHide: () => onModeratePost?.(item.id, item.authorPubkey, 'hide'),
              onHideUser: () => onModeratePost?.(item.id, item.authorPubkey, 'hideUser'),
              locked: lockedIds?.has(item.id),
              pinned: pinnedIds?.has(item.id),
              onLockThread: () => onModeratorLock?.(item.id, item.authorPubkey, !(lockedIds?.has(item.id))),
              onRetag: (label) => onModeratorRetag?.(item.id, item.authorPubkey, label),
              onPin: () => onModeratorPin?.(item.id, item.authorPubkey, !(pinnedIds?.has(item.id))),
            }
          : undefined
      }
      isBookmarked={bookmarkedPostIds?.includes(item.id)}
      onToggleBookmark={onToggleBookmark ? () => onToggleBookmark(item.id) : undefined}
      onReportPost={onReportPost ? () => onReportPost(item.id, item.authorPubkey) : undefined}
    />
  // eslint-disable-next-line react-hooks/exhaustive-deps
  ), [items, labels, sendStatus, onVote, onItemPress, onRetry, onCancel, onAuthorPress, onVotePoll, onLookupEvent, onOpenNostrPost, isModerator, onModeratePost, lockedIds, pinnedIds, onModeratorLock, onModeratorRetag, onModeratorPin, bookmarkedPostIds, onToggleBookmark, onReportPost]);

  return (
    <FlatList
      ref={ref}
      style={styles.list}
      contentContainerStyle={styles.content}
      data={items.slice(0, visibleCount)}
      keyExtractor={item => item.id}
      onScroll={onScroll}
      onEndReached={() => setVisibleCount(n => Math.min(n + PAGE_SIZE, items.length))}
      onEndReachedThreshold={0.3}
      scrollEventThrottle={100}
      removeClippedSubviews
      maxToRenderPerBatch={4}
      updateCellsBatchingPeriod={60}
      windowSize={11}
      initialNumToRender={8}
      ListHeaderComponent={header ?? null}
      ListFooterComponent={footer ?? null}
      ListEmptyComponent={
        <View style={styles.empty}>
          <Text style={styles.emptyText}>No posts yet.</Text>
        </View>
      }
      renderItem={renderItem}
      // Centring the just-read post on Back can target an index not yet measured (no
      // getItemLayout — variable heights). Degrade gracefully: jump to an estimated offset, then
      // settle exactly on the next frame once that region has rendered.
      onScrollToIndexFailed={info => {
        const list = typeof ref === 'function' ? null : ref?.current;
        list?.scrollToOffset({offset: info.averageItemLength * info.index, animated: false});
        setTimeout(() => {
          list?.scrollToIndex({index: info.index, viewPosition: 0.5, animated: false});
        }, 50);
      }}
    />
  );
});

const styles = StyleSheet.create({
  list: {flex: 1},
  // Cards carry their own side inset + top gap; the list only needs a tail so the last card
  // clears the bottom edge.
  content: {paddingBottom: 28},
  empty: {flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24},
  emptyText: {color: '#8a8a8a', fontSize: 14, fontWeight: '400'},
});
