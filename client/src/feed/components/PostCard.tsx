/**
 * PostCard — one Reddit-style feed card (PLAN.md §2 / Step 12). Presentational only.
 */
import React from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import type {FeedItem} from '../feed';
import type {VoteDirection} from '../voting';
import {VoteBar} from './VoteBar';

export interface PostCardProps {
  item: FeedItem;
  onVote?: (direction: VoteDirection) => void;
  onPress?: () => void;
}

function shortNpub(npub: string): string {
  return npub.length > 16 ? `${npub.slice(0, 12)}…${npub.slice(-4)}` : npub;
}

export function PostCard({item, onVote, onPress}: PostCardProps): React.JSX.Element {
  return (
    <Pressable style={styles.card} onPress={onPress}>
      <Text style={styles.author}>{shortNpub(item.author)}</Text>
      <Text style={styles.content}>{item.content}</Text>
      {item.tags.length > 0 && (
        <View style={styles.tagRow}>
          {item.tags.map(tag => (
            <Text key={tag} style={styles.tag}>
              {`#${tag}`}
            </Text>
          ))}
        </View>
      )}
      <View style={styles.footer}>
        {onVote ? (
          <VoteBar score={item.score} onVote={onVote} />
        ) : (
          <Text style={styles.score}>{item.score > 0 ? `+${item.score}` : item.score}</Text>
        )}
        <Text style={styles.threadHint}>comments →</Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    padding: 12,
    marginVertical: 6,
    marginHorizontal: 12,
    borderRadius: 10,
    backgroundColor: '#161616',
  },
  author: {fontSize: 12, color: '#8a8a8a', marginBottom: 4},
  content: {fontSize: 15, color: '#f2f2f2'},
  tagRow: {flexDirection: 'row', flexWrap: 'wrap', marginTop: 8},
  tag: {
    fontSize: 12,
    color: '#9ecbff',
    backgroundColor: '#1f2b3a',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 8,
    marginRight: 6,
    marginBottom: 4,
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 10,
  },
  score: {fontSize: 13, color: '#8a8a8a'},
  threadHint: {fontSize: 12, color: '#444'},
});
