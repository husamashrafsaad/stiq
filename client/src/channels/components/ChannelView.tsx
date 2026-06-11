/**
 * ChannelView (PLAN.md §3.7 / Step 21). Channel header + broadcast messages; the owner gets
 * a composer (channels are owner-broadcast).
 */
import React, {useState} from 'react';
import {FlatList, Pressable, SafeAreaView, StyleSheet, Text, TextInput, View} from 'react-native';
import type {Event} from 'nostr-tools/pure';
import type {Channel} from '../channels';

export interface ChannelViewProps {
  channel: Channel;
  messages: Event[];
  isOwner: boolean;
  onBroadcast: (text: string) => void;
}

export function ChannelView({
  channel,
  messages,
  isOwner,
  onBroadcast,
}: ChannelViewProps): React.JSX.Element {
  const [draft, setDraft] = useState('');
  const send = (): void => {
    if (draft.trim()) {
      onBroadcast(draft);
      setDraft('');
    }
  };

  return (
    <SafeAreaView style={styles.root}>
      <View style={styles.header}>
        <Text style={styles.name}>{channel.name}</Text>
        {channel.about ? <Text style={styles.about}>{channel.about}</Text> : null}
      </View>
      {messages.length === 0 ? (
        <Text style={styles.empty}>No broadcasts yet.</Text>
      ) : (
        <FlatList
          data={messages}
          keyExtractor={m => m.id}
          renderItem={({item}) => (
            <View style={styles.message}>
              <Text style={styles.messageText}>{item.content}</Text>
            </View>
          )}
        />
      )}
      {isOwner && (
        <View style={styles.composer}>
          <TextInput
            style={styles.input}
            value={draft}
            onChangeText={setDraft}
            placeholder="Broadcast…"
            placeholderTextColor="#6a6a6a"
          />
          <Pressable style={styles.button} onPress={send} accessibilityLabel="broadcast">
            <Text style={styles.buttonText}>Send</Text>
          </Pressable>
        </View>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: '#0b0b0b'},
  header: {padding: 16, borderBottomColor: '#181818', borderBottomWidth: 1},
  name: {color: '#f2f2f2', fontSize: 18, fontWeight: '700'},
  about: {color: '#9a9a9a', fontSize: 13, marginTop: 4},
  empty: {color: '#8a8a8a', fontSize: 13, padding: 16},
  message: {paddingHorizontal: 16, paddingVertical: 10, borderBottomColor: '#141414', borderBottomWidth: 1},
  messageText: {color: '#e8e8e8', fontSize: 15},
  composer: {flexDirection: 'row', padding: 8, alignItems: 'center'},
  input: {flex: 1, color: '#f2f2f2', fontSize: 14, marginRight: 8},
  button: {backgroundColor: '#2b5fac', borderRadius: 8, paddingHorizontal: 14, paddingVertical: 8},
  buttonText: {color: '#fff', fontWeight: '600'},
});
