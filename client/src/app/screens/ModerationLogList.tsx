/**
 * Moderation Log tab (PLAN.md §3.4 / Step 9). Shows hidden posts, each attributed to the
 * moderator npub that hid it.
 */
import React from 'react';
import {FlatList, StyleSheet, Text, View} from 'react-native';
import type {ModeratedLogItem} from '../../feed/feed';
import {PostCard} from '../../feed/components/PostCard';

function shortNpub(npub: string): string {
  return npub.length > 16 ? `${npub.slice(0, 12)}…${npub.slice(-4)}` : npub;
}

export function ModerationLogList({log}: {log: ModeratedLogItem[]}): React.JSX.Element {
  if (log.length === 0) {
    return (
      <View style={styles.empty}>
        <Text style={styles.emptyText}>Nothing has been hidden.</Text>
      </View>
    );
  }
  return (
    <FlatList
      data={log}
      keyExtractor={entry => entry.item.id}
      renderItem={({item: entry}) => (
        <View>
          <Text style={styles.attribution}>{`Hidden by ${shortNpub(entry.moderatorNpub)}`}</Text>
          <PostCard item={entry.item} />
        </View>
      )}
    />
  );
}

const styles = StyleSheet.create({
  empty: {flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24},
  emptyText: {color: '#8a8a8a', fontSize: 14},
  attribution: {color: '#c98a8a', fontSize: 12, marginTop: 10, marginHorizontal: 12},
});
