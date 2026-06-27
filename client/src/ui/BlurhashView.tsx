/**
 * BlurhashView — renders a decoded BlurHash as a grid of plain RN Views (Tier 0).
 *
 * No native module, no canvas, no <Image>, and crucially no network: the hash already
 * lives in the post's signed event, so this is a colorful preview with zero IP-leak risk.
 * The grid of flex cells scales to fill whatever box the parent gives it.
 */
import React, {useMemo} from 'react';
import {StyleSheet, View, type StyleProp, type ViewStyle} from 'react-native';
import {decodeBlurhash} from '../media/blurhash';
import {colors} from './theme';

export interface BlurhashViewProps {
  hash?: string;
  /** Grid resolution; higher = smoother but more Views. */
  resolution?: number;
  style?: StyleProp<ViewStyle>;
}

export function BlurhashView({hash, resolution = 8, style}: BlurhashViewProps): React.JSX.Element {
  const grid = useMemo(
    () => (hash ? decodeBlurhash(hash, resolution, resolution) : null),
    [hash, resolution],
  );

  if (!grid) {
    return <View style={[styles.fallback, style]} />;
  }

  const rows: string[][] = [];
  for (let r = 0; r < grid.rows; r++) {
    rows.push(grid.colors.slice(r * grid.cols, r * grid.cols + grid.cols));
  }

  return (
    <View style={[styles.container, style]}>
      {rows.map((row, ri) => (
        <View key={ri} style={styles.row}>
          {row.map((color, ci) => (
            <View key={ci} style={[styles.cell, {backgroundColor: color}]} />
          ))}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {...StyleSheet.absoluteFillObject, flexDirection: 'column'},
  row: {flex: 1, flexDirection: 'row'},
  cell: {flex: 1},
  fallback: {...StyleSheet.absoluteFillObject, backgroundColor: colors.surfaceAlt},
});
