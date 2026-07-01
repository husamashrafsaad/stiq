/**
 * ChannelComposer — the message input row: an optional embed-ribbon button, the input pill, and the
 * accent circular ↑ send button (§6). One composer visual for channels and group chat; callers vary
 * the placeholder, the embed affordance, and accessibility labels.
 */
import React from 'react';
import {Pressable, StyleSheet, Text, TextInput, View, type NativeSyntheticEvent, type TextInputSelectionChangeEventData} from 'react-native';
import {dirAlign, firstStrongDir, splitParagraphs} from '../../../ui/textDirection';
import {colors, ctSpace, ctSend, ctWeight} from '../../tokens';

export function ChannelComposer({
  value,
  onChangeText,
  onSelectionChange,
  placeholder,
  onSend,
  onEmbed,
  onExpand,
  onRecordVoice,
  accessibilityInput,
  accessibilitySend = 'send',
}: {
  value: string;
  onChangeText: (t: string) => void;
  onSelectionChange?: (e: NativeSyntheticEvent<TextInputSelectionChangeEventData>) => void;
  placeholder: string;
  onSend: () => void;
  /** Show the embed-ribbon button to the left of the input. Omit to hide it. */
  onEmbed?: () => void;
  /** Show the ⤢ expand button that opens the full WYSIWYG editor (No.8). Omit to hide it. */
  onExpand?: () => void;
  /** Show a 🎙️ button that records a voice clip and embeds it inline (No.9). Omit to hide it. */
  onRecordVoice?: () => void;
  accessibilityInput?: string;
  accessibilitySend?: string;
}): React.JSX.Element {
  // Auto-flip the input to its FIRST paragraph's direction (per-paragraph, first strong char). RN
  // can't align individual paragraphs differently within one TextInput, so it follows paragraph 1.
  const inputDir = dirAlign(firstStrongDir(splitParagraphs(value)[0] ?? value));
  return (
    <View style={s.row}>
      {onEmbed && (
        <Pressable style={s.embedBtn} onPress={onEmbed} accessibilityLabel="embed a saved post">
          <Text style={s.embedIcon}>🔖</Text>
        </Pressable>
      )}
      {onExpand && (
        <Pressable style={s.embedBtn} onPress={onExpand} accessibilityLabel="open the full editor">
          <Text style={s.expandIcon}>⤢</Text>
        </Pressable>
      )}
      <TextInput
        style={[s.input, inputDir]}
        value={value}
        onChangeText={onChangeText}
        onSelectionChange={onSelectionChange}
        placeholder={placeholder}
        placeholderTextColor={colors.textMuted}
        multiline
        blurOnSubmit={false}
        accessibilityLabel={accessibilityInput}
      />
      {onRecordVoice && (
        <Pressable style={s.embedBtn} onPress={onRecordVoice} accessibilityLabel="record voice message">
          <Text style={s.embedIcon}>🎙️</Text>
        </Pressable>
      )}
      <Pressable style={s.sendBtn} onPress={onSend} accessibilityLabel={accessibilitySend}>
        <Text style={s.sendText}>↑</Text>
      </Pressable>
    </View>
  );
}

const s = StyleSheet.create({
  row: {flexDirection: 'row', alignItems: 'flex-end', padding: ctSpace.authorGap, gap: ctSpace.authorGap, borderTopWidth: 1, borderTopColor: colors.border},
  embedBtn: {
    width: ctSend.size,
    height: ctSend.size,
    borderRadius: ctSend.radius,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderLight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  embedIcon: {fontSize: 16},
  expandIcon: {fontSize: 18, color: colors.textSecondary},
  // A rounded-rectangle input (NOT a full pill): a 999 radius turns into a giant ellipse once the
  // text grows onto several lines (No.4 — the "off design" oval blob). A fixed 18px radius keeps a
  // clean rounded-rect as it grows. For anything longer, the ⤢ expand button opens the full editor.
  input: {
    flex: 1,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 18,
    paddingHorizontal: 14,
    paddingVertical: 9,
    color: colors.textPrimary,
    fontSize: 15,
    // No.6: grow with the message to a modest height, then scroll internally; expand → full editor.
    maxHeight: 132,
    textAlignVertical: 'top',
  },
  sendBtn: {
    width: ctSend.size,
    height: ctSend.size,
    borderRadius: ctSend.radius,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sendText: {color: colors.onAccent, fontSize: ctSend.arrow, fontWeight: ctWeight.bold},
});
