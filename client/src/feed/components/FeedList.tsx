/**
 * FeedList — the main community feed (PLAN.md §2 / Step 12). Renders feed items as cards.
 */
import React, {forwardRef, useCallback, useMemo} from 'react';
import {FlatList, RefreshControl, StyleSheet, Text, View, type NativeScrollEvent, type NativeSyntheticEvent} from 'react-native';
import {colors} from '../../ui/theme';
import type {FeedItem} from '../feed';
import type {VoteDirection} from '../voting';
import type {SendStatus} from '../../nostr/outbox';
import {DEFAULT_LABELS, type LabelConfig, type PostLabel} from '../labels';
import {PostCard} from './PostCard';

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
  /** Auto-pagination: fired as the user nears the end so more items load without a manual tap. */
  onEndReached?: () => void;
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
  /** Pull-to-refresh: whether the resync spinner is showing. */
  refreshing?: boolean;
  /** Pull-to-refresh: invoked when the user pulls down at the top of the feed. */
  onRefresh?: () => void;
}

export const FeedList = forwardRef<FlatList<FeedItem>, FeedListProps>(function FeedList(
  {items, labels = DEFAULT_LABELS, sendStatus, onVote, onItemPress, onRetry, onCancel, onAuthorPress, onScroll, onEndReached, onLookupEvent, onOpenNostrPost, isModerator, onModeratePost, lockedIds, pinnedIds, onModeratorLock, onModeratorRetag, onModeratorPin, bookmarkedPostIds, onToggleBookmark, onReportPost, header, footer, refreshing, onRefresh},
  ref,
): React.JSX.Element {
  const bookmarkedSet = useMemo(() => new Set(bookmarkedPostIds), [bookmarkedPostIds]);
  const renderItem = useCallback(({item}: {item: FeedItem; index: number}) => (
    <PostCard
      item={item}
      labels={labels}
      status={sendStatus?.get(item.id)}
      onVote={onVote ? dir => onVote(item.id, item.authorPubkey, dir) : undefined}
      onPress={onItemPress ? () => onItemPress(item) : undefined}
      onRetry={onRetry ? () => onRetry(item.id) : undefined}
      onCancel={onCancel ? () => onCancel(item.id) : undefined}
      onAuthorPress={onAuthorPress ? () => onAuthorPress(item.authorPubkey) : undefined}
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
      isBookmarked={bookmarkedSet.has(item.id)}
      onToggleBookmark={onToggleBookmark ? () => onToggleBookmark(item.id) : undefined}
      onReportPost={onReportPost ? () => onReportPost(item.id, item.authorPubkey) : undefined}
    />
  ), [bookmarkedSet, labels, sendStatus, onVote, onItemPress, onRetry, onCancel, onAuthorPress, onLookupEvent, onOpenNostrPost, isModerator, onModeratePost, lockedIds, pinnedIds, onModeratorLock, onModeratorRetag, onModeratorPin, onToggleBookmark, onReportPost]);

  return (
    <FlatList
      ref={ref}
      style={styles.list}
      contentContainerStyle={styles.content}
      data={items}
      keyExtractor={item => item.id}
      onScroll={onScroll}
      // Also evaluate on settle: a throttled onScroll drops the final resting frame when a fling
      // stops between windows, which would otherwise leave the jump-to-top button stuck visible at
      // the very top. Momentum/drag end always report the true final offset.
      onMomentumScrollEnd={onScroll}
      onScrollEndDrag={onScroll}
      onEndReached={onEndReached}
      onEndReachedThreshold={0.6}
      scrollEventThrottle={16}
      removeClippedSubviews
      maxToRenderPerBatch={4}
      updateCellsBatchingPeriod={60}
      windowSize={11}
      initialNumToRender={8}
      ListHeaderComponent={header ?? null}
      ListFooterComponent={footer ?? null}
      refreshControl={
        onRefresh
          ? <RefreshControl
              refreshing={!!refreshing}
              onRefresh={onRefresh}
              tintColor={colors.accent}
              colors={[colors.accent]}
              progressBackgroundColor={colors.surface}
            />
          : undefined
      }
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
