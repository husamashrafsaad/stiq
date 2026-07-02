/**
 * ReactionPicker — the shared emoji-set control for configuring a space's allowed one-tap
 * reactions. Used by CreateChannel, the shared EditChannelModal (channels + groups), and
 * ChannelDetail so every space type (public/private channel, group, broadcast) gets the same
 * picker. The chosen emojis become `ChannelMetadata.reactions` / `GroupMeta.reactions`, which
 * the cards render via {@link ReactionChips} (RC-1).
 *
 * A tap toggles an emoji in/out of the set; deselecting everything = no reactions on that space.
 */
import React from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import {colors, radius, weight} from '../../ui/theme';
import {DEFAULT_SPACE_REACTIONS} from '../spaceRules';

/** The default palette offered when configuring a space's reactions. Single source of truth lives in
 * spaceRules (model layer) so the create/edit UI and the group fallback all agree. */
export const DEFAULT_REACTION_PALETTE: string[] = [...DEFAULT_SPACE_REACTIONS];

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
});
