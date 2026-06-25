/**
 * SortTabs — Rising / New selector (picture 2).
 * "Rising" maps to the existing hot-decay sort; "New" is newest-first.
 */
import React from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import type {SortMode} from '../sort';
import {colors, radius, space, type as typeScale, weight} from '../../ui/theme';

const MODES: SortMode[] = ['hot', 'new'];
const LABEL: Record<SortMode, string> = {hot: 'Rising', new: 'New', top: 'Top'};

export interface SortTabsProps {
  sort: SortMode;
  onSort: (mode: SortMode) => void;
}

export function SortTabs({sort, onSort}: SortTabsProps): React.JSX.Element {
  // Active tab anchors to the left: render the selected mode first, the rest after.
  const ordered = [...MODES].sort((a, b) => (a === sort ? -1 : b === sort ? 1 : 0));
  return (
    <View style={s.row}>
      {ordered.map(mode => (
        <Pressable
          key={mode}
          accessibilityLabel={`sort-${mode}`}
          style={[s.tab, sort === mode && s.active]}
          onPress={() => onSort(mode)}>
          <Text style={[s.text, sort === mode && s.textActive]}>{LABEL[mode]}</Text>
        </Pressable>
      ))}
    </View>
  );
}

const s = StyleSheet.create({
  row: {flexDirection: 'row', paddingHorizontal: space.md, paddingVertical: space.sm, gap: space.sm},
  tab: {paddingVertical: 6, paddingHorizontal: space.lg, borderRadius: radius.pill, backgroundColor: colors.surface},
  active: {backgroundColor: colors.accent},
  text: {color: colors.textSecondary, fontSize: typeScale.label, fontWeight: weight.semibold},
  textActive: {color: colors.onAccent},
});
