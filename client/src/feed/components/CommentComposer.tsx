/**
 * CommentComposer — write a comment or reply (PLAN.md §2 / Step 14).
 */
import React, {useState} from 'react';
import {Pressable, StyleSheet, Text, TextInput, View} from 'react-native';
import {colors, space, radius, type as typeScale, weight} from '../../ui/theme';

export interface CommentComposerProps {
  onSubmit: (content: string) => void;
  placeholder?: string;
  /** Action button label — "Comment" for a new top-level comment, "Reply" when replying, etc. */
  submitLabel?: string;
}

export function CommentComposer({
  onSubmit,
  placeholder = 'Add a comment…',
  submitLabel = 'Reply',
}: CommentComposerProps): React.JSX.Element {
  const [content, setContent] = useState('');

  const submit = (): void => {
    if (content.trim()) {
      onSubmit(content);
      setContent('');
    }
  };

  const empty = !content.trim();

  return (
    <View style={styles.root}>
      <TextInput
        style={styles.input}
        value={content}
        onChangeText={setContent}
        placeholder={placeholder}
        placeholderTextColor={colors.textMuted}
        multiline
      />
      <Pressable
        style={[styles.button, empty && styles.buttonDisabled]}
        onPress={submit}
        disabled={empty}
        accessibilityLabel="submit-comment">
        <Text style={styles.buttonText}>{submitLabel}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    padding: space.sm,
    gap: space.sm,
    backgroundColor: colors.bg,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  input: {
    flex: 1,
    color: colors.textPrimary,
    fontSize: typeScale.body,
    minHeight: 36,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
  },
  button: {
    backgroundColor: colors.accent,
    borderRadius: radius.pill,
    paddingHorizontal: space.lg,
    paddingVertical: 10,
  },
  buttonDisabled: {opacity: 0.4},
  buttonText: {color: colors.onAccent, fontWeight: weight.semibold, fontSize: typeScale.label},
});
