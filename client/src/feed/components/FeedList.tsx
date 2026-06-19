/**
 * FeedList — the main community feed (PLAN.md §2 / Step 12). Renders feed items as cards.
 */
import React from 'react';
import {FlatList, StyleSheet, Text, View} from 'react-native';
import type {FeedItem} from '../feed';
import type {VoteDirection} from '../voting';
import {PostCard} from './PostCard';

export interface FeedListProps {
  items: FeedItem[];
  onVote?: (postId: string, authorPubkey: string, direction: VoteDirection) => void;
  onItemPress?: (item: FeedItem) => void;
}

export function FeedList({items, onVote, onItemPress}: FeedListProps): React.JSX.Element {
  if (items.length === 0) {
    return (
      <View style={styles.empty}>
        <Text style={styles.emptyText}>No posts yet.</Text>
      </View>
    );
  }
  return (
    <FlatList
      data={items}
      keyExtractor={item => item.id}
      renderItem={({item}) => (
        <PostCard
          item={item}
          onVote={onVote ? dir => onVote(item.id, item.authorPubkey, dir) : undefined}
          onPress={onItemPress ? () => onItemPress(item) : undefined}
        />
      )}
    />
  );
}

const styles = StyleSheet.create({
  empty: {flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24},
  emptyText: {color: '#8a8a8a', fontSize: 14},
});
