/**
 * FeedList — the main community feed (PLAN.md §2 / Step 12). Renders feed items as cards.
 */
import React, {forwardRef} from 'react';
import {FlatList, StyleSheet, Text, View, type NativeScrollEvent, type NativeSyntheticEvent} from 'react-native';
import type {FeedItem} from '../feed';
import type {VoteDirection} from '../voting';
import type {SendStatus} from '../../nostr/outbox';
import {PostCard} from './PostCard';

export interface FeedListProps {
  items: FeedItem[];
  /** Optimistic delivery status by event id (sending/failed indicator). */
  sendStatus?: ReadonlyMap<string, SendStatus>;
  onVote?: (postId: string, authorPubkey: string, direction: VoteDirection) => void;
  onItemPress?: (item: FeedItem) => void;
  onRetry?: (eventId: string) => void;
  onCancel?: (eventId: string) => void;
  onAuthorPress?: (authorPubkey: string) => void;
  onScroll?: (e: NativeSyntheticEvent<NativeScrollEvent>) => void;
  /** Cast/replace a vote on a poll post (NIP-88). */
  onVotePoll?: (pollId: string, optionIds: string[]) => void;
  /** Resolve a quoted post for an inline embed card (NIP-18/27). */
  onLookupEvent?: (id: string) => import('../../ui/NostrLinkPreview').NostrEventSummary | null;
  /** Open a quoted post when its embed is tapped. */
  onOpenNostrPost?: (id: string) => void;
  /** Whether the viewer is a moderator (gates the per-post Hide / Hide-user menu actions). */
  isModerator?: boolean;
  /** Moderator action on a feed post. */
  onModeratePost?: (postId: string, authorPubkey: string, action: 'hide' | 'hideUser') => void;
  /** Scrolls with the feed at the top (compose bar + filters). */
  header?: React.ReactElement | null;
}

export const FeedList = forwardRef<FlatList<FeedItem>, FeedListProps>(function FeedList(
  {items, sendStatus, onVote, onItemPress, onRetry, onCancel, onAuthorPress, onScroll, onVotePoll, onLookupEvent, onOpenNostrPost, isModerator, onModeratePost, header},
  ref,
): React.JSX.Element {
  return (
    <FlatList
      ref={ref}
      data={items}
      keyExtractor={item => item.id}
      onScroll={onScroll}
      scrollEventThrottle={16}
      ListHeaderComponent={header ?? null}
      ListEmptyComponent={
        <View style={styles.empty}>
          <Text style={styles.emptyText}>No posts yet.</Text>
        </View>
      }
      renderItem={({item, index}) => (
        <PostCard
          item={item}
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
                }
              : undefined
          }
        />
      )}
    />
  );
});

const styles = StyleSheet.create({
  empty: {flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24},
  emptyText: {color: '#8a8a8a', fontSize: 14},
});
