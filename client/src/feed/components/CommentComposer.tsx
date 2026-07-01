/**
 * CommentComposer — write a comment or reply (PLAN.md §2 / Step 14).
 */
import React, {useState} from 'react';
import {Pressable, StyleSheet, Text, TextInput, View} from 'react-native';
import {colors, radius} from '../../ui/theme';
import {dirAlign, firstStrongDir, splitParagraphs} from '../../ui/textDirection';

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

  // Auto-flip the field to the FIRST paragraph's direction (per-paragraph, by its first strong
  // character). RN cannot align individual paragraphs differently within one TextInput, so the
  // whole field follows its first paragraph.
  const inputDir = dirAlign(firstStrongDir(splitParagraphs(content)[0] ?? content));

  return (
    <View style={styles.root}>
      <TextInput
        style={[styles.input, inputDir]}
        value={content}
        onChangeText={setContent}
        placeholder={placeholder}
        placeholderTextColor={colors.textMuted}
        multiline
      />
      <Pressable
        style={[styles.send, empty && styles.sendDisabled]}
        onPress={submit}
        disabled={empty}
        accessibilityLabel={`submit-comment ${submitLabel}`}>
        <Text style={styles.sendGlyph}>↑</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 10,
    backgroundColor: colors.bg,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  input: {
    flex: 1,
    color: colors.textPrimary,
    fontSize: 15,
    fontWeight: '400',
    minHeight: 42,
    maxHeight: 120,
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.pill,
    paddingHorizontal: 16,
    paddingVertical: 11,
  },
  send: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sendDisabled: {opacity: 0.4},
  sendGlyph: {color: colors.onAccent, fontSize: 18, fontWeight: '700', lineHeight: 20},
});
