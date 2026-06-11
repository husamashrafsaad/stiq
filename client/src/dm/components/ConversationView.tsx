/**
 * ConversationView — one DM thread + composer (PLAN.md §3 / Step 17).
 */
import React, {useState} from 'react';
import {FlatList, Pressable, StyleSheet, Text, TextInput, View} from 'react-native';
import type {Conversation} from '../conversations';

export interface ConversationViewProps {
  conversation: Conversation;
  selfPubkey: string;
  onSend: (text: string) => void;
}

export function ConversationView({
  conversation,
  selfPubkey,
  onSend,
}: ConversationViewProps): React.JSX.Element {
  const [draft, setDraft] = useState('');
  const send = (): void => {
    if (draft.trim()) {
      onSend(draft);
      setDraft('');
    }
  };

  return (
    <View style={styles.root}>
      <FlatList
        data={conversation.messages}
        keyExtractor={m => m.id}
        renderItem={({item}) => (
          <View style={[styles.bubble, item.sender === selfPubkey ? styles.mine : styles.theirs]}>
            <Text style={styles.text}>{item.text}</Text>
          </View>
        )}
      />
      <View style={styles.composer}>
        <TextInput
          style={styles.input}
          value={draft}
          onChangeText={setDraft}
          placeholder="Message…"
          placeholderTextColor="#6a6a6a"
        />
        <Pressable style={styles.button} onPress={send} accessibilityLabel="send-dm">
          <Text style={styles.buttonText}>Send</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1},
  bubble: {maxWidth: '80%', padding: 8, borderRadius: 10, marginVertical: 3, marginHorizontal: 10},
  mine: {alignSelf: 'flex-end', backgroundColor: '#2b5fac'},
  theirs: {alignSelf: 'flex-start', backgroundColor: '#1d1d1d'},
  text: {color: '#f2f2f2', fontSize: 14},
  composer: {flexDirection: 'row', padding: 8, alignItems: 'center'},
  input: {flex: 1, color: '#f2f2f2', fontSize: 14, marginRight: 8},
  button: {backgroundColor: '#2b5fac', borderRadius: 8, paddingHorizontal: 14, paddingVertical: 8},
  buttonText: {color: '#fff', fontWeight: '600'},
});
