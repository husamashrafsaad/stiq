/**
 * PostCard — one Reddit-style feed card (PLAN.md §2 / Step 12). Presentational only.
 */
import React from 'react';
import {StyleSheet, Text, View} from 'react-native';
import type {FeedItem} from '../feed';

function shortNpub(npub: string): string {
  return npub.length > 16 ? `${npub.slice(0, 12)}…${npub.slice(-4)}` : npub;
}

export function PostCard({item}: {item: FeedItem}): React.JSX.Element {
  return (
    <View style={styles.card}>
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
    </View>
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
});
