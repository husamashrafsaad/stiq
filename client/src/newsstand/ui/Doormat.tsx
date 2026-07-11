/**
 * Doormat — a token-for-token port of the prototype's first-visit entry `.doormat`/`.dm-*`
 * (design_files/newsstand/app.js `renderHomeEntry`, Prototype.html).
 *
 * An INLINE card in the community feed list (at `#doormat-slot`, between the sort/tag row and the
 * composer) — NOT a floating overlay. Three fanned mini-covers, a time-aware serif title
 * ("Tonight's post" / "Today's post"), a "{n} new letters · {who}" line, an animated sheen, and a
 * chevron. Shown on the first visit while letters wait; after the first stand visit it gives way to
 * the header Seal. Rendered from procedural covers only — no download gates it (pillar 1).
 */
import React from 'react';
import {Animated, Easing, Pressable, StyleSheet, Text, View} from 'react-native';
import Svg, {Defs, LinearGradient, Rect, Stop} from 'react-native-svg';
import {Cover} from './Cover';
import {timeAwareTitle} from './tokens';
import type {Cover as CoverData} from '../types';

export interface DoormatProps {
  /** Up to 3 newest pending covers, newest first (rendered fanned). */
  covers: CoverData[];
  /** Total pending-letter count. */
  count: number;
  /** Device-local hour (0-23) for the time-aware title. */
  hour: number;
  onPress: () => void;
}

const MW = 40; // .dm-mini width
const MH = 54; // .dm-mini height
// .dm-mini m0/m1/m2 — left, top, rotate, z, brightness→dark-overlay opacity
const MINI = [
  {left: 14, top: 2, rot: '4deg', z: 3, dim: 0},
  {left: 4, top: 4, rot: '-6deg', z: 2, dim: 0.25},
  {left: 26, top: 5, rot: '10deg', z: 1, dim: 0.45},
];

export function Doormat({covers, count, hour, onPress}: DoormatProps): React.JSX.Element {
  const sheen = React.useRef(new Animated.Value(0)).current;
  React.useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(sheen, {toValue: 1, duration: 1400, easing: Easing.inOut(Easing.ease), useNativeDriver: true}),
        Animated.delay(2200),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [sheen]);

  const fan = covers.slice(0, 3);
  // who = first two publication names (from the covers) + "+N" (app.js `names.slice(0,2) + +extra`).
  const orgs = fan.map(c => c.params.org ?? '').filter(Boolean);
  const who = orgs.slice(0, 2).join(', ') + (count > 2 ? ` +${count - 2}` : '');
  const countLine = `${count} new letter${count === 1 ? '' : 's'}${who ? ` · ${who}` : ''}`;

  return (
    <Pressable style={styles.doormat} onPress={onPress} accessibilityRole="button" accessibilityLabel="Open your newsstand">
      {/* .doormat background: linear-gradient(120deg,#16181d,#141722) */}
      <Svg style={StyleSheet.absoluteFill} pointerEvents="none">
        <Defs>
          <LinearGradient id="dmbg" x1="0" y1="0" x2="1" y2="0.6">
            <Stop offset="0" stopColor="#16181d" />
            <Stop offset="1" stopColor="#141722" />
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="100%" height="100%" fill="url(#dmbg)" />
      </Svg>

      {/* .dm-covers — 66×60 with three fanned minis */}
      <View style={styles.covers}>
        {fan.map((cover, i) => {
          const m = MINI[i] ?? MINI[0]!;
          return (
            <View key={i} style={[styles.mini, {left: m.left, top: m.top, transform: [{rotate: m.rot}], zIndex: m.z}]}>
              <Cover cover={cover} width={MW} height={MH} size="xs" />
              {m.dim > 0 && <View style={[styles.miniDim, {opacity: m.dim}]} pointerEvents="none" />}
            </View>
          );
        })}
      </View>

      <View style={styles.txt}>
        <Text style={styles.title} numberOfLines={1}>{timeAwareTitle(hour)}</Text>
        <Text style={styles.count} numberOfLines={1}>{countLine}</Text>
      </View>

      <Text style={styles.go}>›</Text>

      {/* .sheen — the prototype's LAST child, so the diagonal shimmer sweeps OVER covers/txt/go */}
      <Animated.View
        pointerEvents="none"
        style={[
          styles.sheen,
          {
            opacity: sheen.interpolate({inputRange: [0, 0.25, 0.75, 1], outputRange: [0, 0.55, 0.55, 0]}),
            transform: [{translateX: sheen.interpolate({inputRange: [0, 1], outputRange: [-90, 360]})}, {rotate: '18deg'}],
          },
        ]}
      />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  // .doormat — inline card: margin 12 16 4, gradient, accent border, radius 16
  doormat: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 12,
    marginHorizontal: 16,
    marginBottom: 4,
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: 'rgba(79,142,236,0.38)',
    overflow: 'hidden',
    backgroundColor: '#141722',
  },
  sheen: {position: 'absolute', top: -30, width: 70, height: 160, backgroundColor: 'rgba(158,198,255,0.16)'},
  covers: {position: 'relative', width: 66, height: 60},
  mini: {position: 'absolute', width: MW, height: MH, borderRadius: 5, overflow: 'hidden', shadowColor: '#000', shadowOpacity: 0.5, shadowRadius: 4, shadowOffset: {width: 0, height: 4}, elevation: 4},
  miniDim: {...StyleSheet.absoluteFillObject, backgroundColor: '#000'},
  // .dm-txt — gap 3, marginLeft 13 (the .doormat gap)
  txt: {flex: 1, marginLeft: 13},
  title: {fontFamily: 'serif', fontSize: 16.5, color: '#fff'},
  count: {fontSize: 12, color: '#98989e', marginTop: 3},
  // .dm-go — .doormat gap:13 applies to the txt→chevron pair too
  go: {fontSize: 22, color: '#4f8eec', marginLeft: 13, marginRight: 2},
});
