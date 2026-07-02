/**
 * Reaction controls.
 *
 * CHANNELS (public + private channel) configure their allowed one-tap reaction set via
 * {@link ReactionField} — a plain text field where the admin TYPES the emojis they want; whatever
 * they enter becomes the channel's reactions (rendered as one-tap chips on every post card).
 *
 * GROUPS + DMs don't configure a set — members react with ANY emoji from the ⋯ message menu (see
 * {@link ReactionBar}). {@link ReactionPicker} (tap-to-toggle chips) remains for any surface that
 * still wants a bounded chooser.
 */
import React, {useState} from 'react';
import {Pressable, ScrollView, StyleSheet, Text, TextInput, View} from 'react-native';
import {colors, radius, weight} from '../../ui/theme';
import {DEFAULT_SPACE_REACTIONS} from '../spaceRules';

/** The default palette offered when configuring a space's reactions. Single source of truth lives in
 * spaceRules (model layer) so the create/edit UI and the group fallback all agree. */
export const DEFAULT_REACTION_PALETTE: string[] = [...DEFAULT_SPACE_REACTIONS];

/**
 * Split a string of emojis into individual reactions. Prefers grapheme segmentation (keeps
 * multi-codepoint emoji like ❤️ and ZWJ sequences intact); falls back to code-point splitting on
 * runtimes without Intl.Segmenter. Accepts both packed ("👍🔥🙏") and space-separated input.
 */
export function splitEmojis(input: string): string[] {
  const trimmed = input.replace(/\s+/g, ' ').trim();
  if (!trimmed) return [];
  const Seg = (Intl as unknown as {Segmenter?: new (l?: string, o?: {granularity: string}) => {segment: (s: string) => Iterable<{segment: string}>}}).Segmenter;
  if (Seg) {
    return [...new Seg(undefined, {granularity: 'grapheme'}).segment(trimmed)]
      .map(x => x.segment)
      .filter(g => g.trim());
  }
  return Array.from(trimmed).filter(g => g.trim());
}

/**
 * ReactionField — the channel reaction control: a text field where the admin types the emojis they
 * want as one-tap reactions. Whatever they enter (packed or spaced) becomes the channel's set.
 */
export function ReactionField({
  value,
  onChange,
  placeholder = 'Type emoji — e.g. 👍 ❤️ 🎉',
}: {
  value: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
}): React.JSX.Element {
  const [text, setText] = useState(value.join(' '));
  const handle = (t: string): void => {
    setText(t);
    onChange(splitEmojis(t));
  };
  return (
    <TextInput
      style={s.field}
      value={text}
      onChangeText={handle}
      placeholder={placeholder}
      placeholderTextColor={colors.textMuted}
      autoCapitalize="none"
      autoCorrect={false}
      accessibilityLabel="reaction-emoji-field"
    />
  );
}

/**
 * ReactionBar — the ⋯ message-reaction picker for GROUPS + DMs: a horizontal, scrollable row of
 * common emojis plus a text field to enter ANY emoji. Tapping/entering one calls `onPick`.
 */
export function ReactionBar({
  onPick,
  palette = DEFAULT_REACTION_PALETTE,
}: {
  onPick: (emoji: string) => void;
  palette?: string[];
}): React.JSX.Element {
  const [custom, setCustom] = useState('');
  const submitCustom = (t: string): void => {
    const first = splitEmojis(t)[0];
    setCustom('');
    if (first) onPick(first);
  };
  return (
    <View style={s.barWrap}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.bar} keyboardShouldPersistTaps="handled">
        {palette.map(emoji => (
          <Pressable key={emoji} style={s.barChip} hitSlop={4} onPress={() => onPick(emoji)} accessibilityLabel={`react-${emoji}`}>
            <Text style={s.emoji}>{emoji}</Text>
          </Pressable>
        ))}
      </ScrollView>
      <TextInput
        style={s.barCustom}
        value={custom}
        onChangeText={setCustom}
        onSubmitEditing={e => submitCustom(e.nativeEvent.text)}
        placeholder="＋"
        placeholderTextColor={colors.textMuted}
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="done"
        accessibilityLabel="react-custom-emoji"
      />
    </View>
  );
}

export function ReactionPicker({
  value,
  onChange,
  /** Extra emojis already on the space but outside the default palette are shown too, so editing
   * a space configured elsewhere never silently drops them. */
  palette = DEFAULT_REACTION_PALETTE,
}: {
  value: string[];
  onChange: (next: string[]) => void;
  palette?: string[];
}): React.JSX.Element {
  const selected = new Set(value);
  // Union of the palette and anything already selected, preserving palette order then extras.
  const extras = value.filter(e => !palette.includes(e));
  const all = [...palette, ...extras];
  const toggle = (emoji: string): void => {
    if (selected.has(emoji)) onChange(value.filter(e => e !== emoji));
    else onChange([...value, emoji]);
  };
  return (
    <View style={s.row}>
      {all.map(emoji => {
        const on = selected.has(emoji);
        return (
          <Pressable
            key={emoji}
            style={[s.chip, on && s.chipOn]}
            hitSlop={4}
            onPress={() => toggle(emoji)}
            accessibilityLabel={`reaction-emoji-${emoji}`}
            accessibilityState={{selected: on}}>
            <Text style={s.emoji}>{emoji}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const s = StyleSheet.create({
  row: {flexDirection: 'row', flexWrap: 'wrap', gap: 8},
  chip: {
    minWidth: 40,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1.5,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  chipOn: {borderColor: colors.accent, backgroundColor: colors.accentSoft},
  emoji: {fontSize: 20, fontWeight: weight.regular},
  // ReactionField (channel reaction text entry)
  field: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderLight,
    borderRadius: radius.md,
    paddingHorizontal: 12,
    paddingVertical: 9,
    color: colors.textPrimary,
    fontSize: 18,
  },
  // ReactionBar (⋯ any-emoji picker for groups/DMs)
  barWrap: {flexDirection: 'row', alignItems: 'center', gap: 8},
  bar: {flexDirection: 'row', gap: 6, alignItems: 'center', paddingRight: 4},
  barChip: {
    minWidth: 38,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surfaceAlt,
    borderRadius: radius.md,
    paddingHorizontal: 8,
    paddingVertical: 6,
  },
  barCustom: {
    width: 44,
    textAlign: 'center',
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: colors.borderLight,
    borderRadius: radius.md,
    paddingVertical: 6,
    color: colors.textPrimary,
    fontSize: 18,
  },
});
