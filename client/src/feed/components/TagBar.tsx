/**
 * TagBar — flair-style tag filter (PLAN.md §2 / Step 15). "All" clears the filter.
 */
import React from 'react';
import {Pressable, ScrollView, StyleSheet, Text} from 'react-native';
import type {TagCount} from '../sort';
export interface TagBarProps {
  tags: TagCount[];
  selected: string | null;
  onSelect: (tag: string | null) => void;
}

export function TagBar({tags, selected, onSelect}: TagBarProps): React.JSX.Element {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.row}>
      <Chip label="All" active={selected === null} onPress={() => onSelect(null)} />
      {tags.map(({tag, count}) => (
        <Chip
          key={tag}
          label={`#${tag} ${count}`}
          active={selected === tag}
          onPress={() => onSelect(tag)}
        />
      ))}
    </ScrollView>
  );
}

function Chip({
  label,
  active,
  onPress,
}: {
  label: string;
  active: boolean;
  onPress: () => void;
}): React.JSX.Element {
  return (
    <Pressable style={[styles.chip, active && styles.active]} onPress={onPress}>
      <Text style={[styles.text, active && styles.textActive]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {paddingHorizontal: 8, paddingVertical: 4, maxHeight: 40},
  chip: {paddingVertical: 5, paddingHorizontal: 10, borderRadius: 14, marginRight: 6, backgroundColor: '#161616'},
  active: {backgroundColor: '#2b5fac'},
  text: {color: '#9a9a9a', fontSize: 12, fontWeight: '400'},
  textActive: {color: '#ffffff'},
});
