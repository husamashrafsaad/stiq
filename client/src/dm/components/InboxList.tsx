/**
 * InboxList — conversations overview (PLAN.md §3 / Step 17).
 */
import React from 'react';
import {FlatList, Pressable, StyleSheet, Text, View} from 'react-native';
import type {Conversation} from '../conversations';

function shortNpub(npub: string): string {
  return npub.length > 16 ? `${npub.slice(0, 12)}…` : npub;
}

export interface InboxListProps {
  conversations: Conversation[];
  onOpen: (peer: string) => void;
}

export function InboxList({conversations, onOpen}: InboxListProps): React.JSX.Element {
  if (conversations.length === 0) {
    return (
      <View style={styles.empty}>
        <Text style={styles.emptyText}>No messages.</Text>
      </View>
    );
  }
  return (
    <FlatList
      data={conversations}
      keyExtractor={c => c.peer}
      renderItem={({item}) => (
        <Pressable style={styles.row} onPress={() => onOpen(item.peer)}>
          <Text style={styles.peer}>{shortNpub(item.peerNpub)}</Text>
          <Text style={styles.preview} numberOfLines={1}>
            {item.preview}
          </Text>
        </Pressable>
      )}
    />
  );
}

const styles = StyleSheet.create({
  empty: {flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24},
  emptyText: {color: '#8a8a8a', fontSize: 14},
  row: {padding: 12, borderBottomColor: '#1a1a1a', borderBottomWidth: 1},
  peer: {color: '#f2f2f2', fontSize: 14, fontWeight: '600'},
  preview: {color: '#9a9a9a', fontSize: 13, marginTop: 2},
});
