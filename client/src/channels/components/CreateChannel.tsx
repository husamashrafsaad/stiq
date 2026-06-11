/**
 * CreateChannel (PLAN.md §3.7 / Step 21). A minimal form to create an account-owned channel.
 */
import React, {useState} from 'react';
import {Pressable, StyleSheet, Text, TextInput, View} from 'react-native';
import type {ChannelMetadata} from '../channels';

export interface CreateChannelProps {
  onCreate: (meta: ChannelMetadata) => void;
}

export function CreateChannel({onCreate}: CreateChannelProps): React.JSX.Element {
  const [name, setName] = useState('');
  const [about, setAbout] = useState('');

  const create = (): void => {
    if (name.trim()) {
      onCreate({name: name.trim(), about: about.trim() || undefined});
      setName('');
      setAbout('');
    }
  };

  return (
    <View style={styles.root}>
      <Text style={styles.title}>New channel</Text>
      <TextInput
        style={styles.input}
        value={name}
        onChangeText={setName}
        placeholder="Channel name"
        placeholderTextColor="#6a6a6a"
      />
      <TextInput
        style={styles.input}
        value={about}
        onChangeText={setAbout}
        placeholder="About (optional)"
        placeholderTextColor="#6a6a6a"
      />
      <Pressable style={styles.button} onPress={create} accessibilityLabel="create-channel">
        <Text style={styles.buttonText}>Create</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {padding: 16},
  title: {color: '#f2f2f2', fontSize: 16, fontWeight: '700', marginBottom: 10},
  input: {color: '#f2f2f2', fontSize: 15, backgroundColor: '#161616', borderRadius: 8, padding: 10, marginBottom: 10},
  button: {backgroundColor: '#2b5fac', borderRadius: 8, padding: 12, alignItems: 'center'},
  buttonText: {color: '#fff', fontWeight: '600'},
});
