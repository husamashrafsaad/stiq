/**
 * GenerativeBanner — an abstract header derived from a seed (post id), rendered as a row of
 * colored RN Views. Tier 0: deterministic, local, nothing fetched. Gives long-form posts a
 * unique visual identity without hosting a cover image.
 */
import React, {useMemo} from 'react';
import {StyleSheet, View, type StyleProp, type ViewStyle} from 'react-native';
import {bannerColors} from '../media/identicon';
import {radius} from './theme';

export interface GenerativeBannerProps {
  seed: string;
  height?: number;
  bands?: number;
  style?: StyleProp<ViewStyle>;
}

export function GenerativeBanner({seed, height = 96, bands = 6, style}: GenerativeBannerProps): React.JSX.Element {
  const colorList = useMemo(() => bannerColors(seed, bands), [seed, bands]);
  return (
    <View style={[{height, borderRadius: radius.sm}, styles.wrap, style]}>
      {colorList.map((c, i) => (
        <View key={i} style={[styles.band, {backgroundColor: c}]} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {flexDirection: 'row', overflow: 'hidden'},
  band: {flex: 1},
});
