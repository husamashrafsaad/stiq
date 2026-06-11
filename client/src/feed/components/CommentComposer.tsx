/**
 * CommentComposer — write a comment or reply (PLAN.md §2 / Step 14).
 */
import React, {useState} from 'react';
import {Pressable, StyleSheet, Text, TextInput, View} from 'react-native';

export interface CommentComposerProps {
  onSubmit: (content: string) => void;
  placeholder?: string;
}

export function CommentComposer({
  onSubmit,
  placeholder = 'Add a comment…',
}: CommentComposerProps): React.JSX.Element {
  const [content, setContent] = useState('');

  const submit = (): void => {
    if (content.trim()) {
      onSubmit(content);
      setContent('');
    }
  };

  return (
    <View style={styles.root}>
      <TextInput
        style={styles.input}
        value={content}
        onChangeText={setContent}
        placeholder={placeholder}
        placeholderTextColor="#6a6a6a"
        multiline
      />
      <Pressable style={styles.button} onPress={submit} accessibilityLabel="submit-comment">
        <Text style={styles.buttonText}>Reply</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flexDirection: 'row', alignItems: 'flex-end', padding: 10, backgroundColor: '#101010'},
  input: {flex: 1, color: '#f2f2f2', fontSize: 14, minHeight: 36, marginRight: 8},
  button: {backgroundColor: '#2b5fac', borderRadius: 8, paddingHorizontal: 14, paddingVertical: 8},
  buttonText: {color: '#fff', fontWeight: '600'},
});
