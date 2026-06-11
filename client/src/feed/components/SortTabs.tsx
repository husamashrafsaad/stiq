/**
 * SortTabs — Hot / New / Top selector (PLAN.md §2 / Step 15).
 */
import React from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import type {SortMode} from '../sort';

const MODES: SortMode[] = ['hot', 'new', 'top'];
const LABEL: Record<SortMode, string> = {hot: 'Hot', new: 'New', top: 'Top'};

export interface SortTabsProps {
  sort: SortMode;
  onSort: (mode: SortMode) => void;
}

export function SortTabs({sort, onSort}: SortTabsProps): React.JSX.Element {
  return (
    <View style={styles.row}>
      {MODES.map(mode => (
        <Pressable
          key={mode}
          accessibilityLabel={`sort-${mode}`}
          style={[styles.tab, sort === mode && styles.active]}
          onPress={() => onSort(mode)}>
          <Text style={[styles.text, sort === mode && styles.textActive]}>{LABEL[mode]}</Text>
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {flexDirection: 'row', paddingHorizontal: 8, paddingVertical: 6},
  tab: {paddingVertical: 6, paddingHorizontal: 14, borderRadius: 16, marginRight: 8},
  active: {backgroundColor: '#1f2b3a'},
  text: {color: '#8a8a8a', fontSize: 13, fontWeight: '600'},
  textActive: {color: '#9ecbff'},
});
