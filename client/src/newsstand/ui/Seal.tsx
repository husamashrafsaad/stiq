/**
 * The newsstand Seal — a token-for-token port of the prototype's header entry `.nseal`/`.nseal-dot`
 * (design_files/newsstand/app.js `renderHomeEntry`, Prototype.html).
 *
 * A 36×36 header icon that lives in the community feed's action row (between Search and the avatar),
 * NOT a floating FAB. Inline SVG newsstand glyph (a framed sheet with three rules); brighter (`lit`)
 * when letters wait; a small accent count badge top-right. Tapping opens the newsstand. This is the
 * "later visits" entry — the first visit shows the inline Doormat instead (see Doormat + MainScreen).
 */
import React from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import Svg, {Path, Rect} from 'react-native-svg';
import {T} from './tokens';

export interface SealProps {
  /** Pending-letter count. >0 → the seal is `lit` and shows the badge. */
  count: number;
  onPress: () => void;
}

export function Seal({count, onPress}: SealProps): React.JSX.Element {
  const lit = count > 0;
  const stroke = lit ? T.text : T.textDim;
  return (
    <Pressable onPress={onPress} style={styles.seal} hitSlop={8} accessibilityRole="button" accessibilityLabel="Newsstand">
      <Svg width={22} height={22} viewBox="0 0 24 24" fill="none" stroke={stroke} strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round">
        <Rect x={4} y={5} width={16} height={15} rx={2.5} />
        <Path d="M8 9.5h8M8 13h8M8 16.5h4.5" />
      </Svg>
      {lit ? (
        <View style={styles.dot}>
          <Text style={styles.dotText}>{count}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  // .nseal — 36×36, centred
  seal: {width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center'},
  // .nseal-dot — accent badge top-right, 2px bg-coloured border
  dot: {
    position: 'absolute',
    top: -1,
    right: -1,
    minWidth: 15,
    height: 15,
    borderRadius: 8,
    paddingHorizontal: 3,
    backgroundColor: T.accent,
    borderWidth: 2,
    borderColor: T.bg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dotText: {color: '#fff', fontSize: 9.5, fontWeight: '700'},
});
