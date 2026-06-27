/**
 * Identicon — a deterministic avatar derived from a seed (pubkey), rendered as RN Views.
 * Tier 0: no image hosted, nothing fetched. Same seed → same avatar everywhere.
 */
import React, {useMemo} from 'react';
import {StyleSheet, View, type StyleProp, type ViewStyle} from 'react-native';
import {buildIdenticon} from '../media/identicon';
import {radius} from './theme';

export interface IdenticonProps {
  seed: string;
  size?: number;
  /** Identicon grid resolution (odd looks best for symmetry). */
  resolution?: number;
  style?: StyleProp<ViewStyle>;
}

export function Identicon({seed, size = 36, resolution = 5, style}: IdenticonProps): React.JSX.Element {
  const icon = useMemo(() => buildIdenticon(seed, resolution), [seed, resolution]);
  const rows: boolean[][] = [];
  for (let r = 0; r < icon.size; r++) {
    rows.push(icon.cells.slice(r * icon.size, r * icon.size + icon.size));
  }
  return (
    <View
      style={[{width: size, height: size, backgroundColor: icon.background, borderRadius: radius.sm}, styles.wrap, style]}
      accessibilityLabel="avatar">
      {rows.map((row, ri) => (
        <View key={ri} style={styles.row}>
          {row.map((on, ci) => (
            <View key={ci} style={[styles.cell, on && {backgroundColor: icon.color}]} />
          ))}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {overflow: 'hidden', padding: 3, flexDirection: 'column'},
  row: {flex: 1, flexDirection: 'row'},
  cell: {flex: 1, borderRadius: 1},
});
