/**
 * Doormat (NEWSSTAND_ARCHITECTURE.md §6; handoff README §1).
 *
 * The first-visit entry to the newsstand from the community feed: a card announcing pending letters,
 * with three fanned mini-covers, a time-aware title ("Tonight's post" / "Today's post"), a count
 * line, and an animated sheen. After the first stand visit it gives way to the header seal (see
 * AppShell). Rendered from procedural covers only — no bundle download gates it (pillar 1).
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

const MW = 40;
const MH = 54;
const ROT = ['4deg', '-6deg', '10deg'];

export function Doormat({covers, count, hour, onPress}: DoormatProps): React.JSX.Element {
  const sheen = React.useRef(new Animated.Value(0)).current;

  React.useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(sheen, {toValue: 1, duration: 1800, easing: Easing.inOut(Easing.ease), useNativeDriver: true}),
        Animated.delay(2400),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [sheen]);

  const fan = covers.slice(0, 3);
  const countLine = count === 1 ? '1 new letter' : `${count} new letters`;

  return (
    <Pressable style={styles.wrap} onPress={onPress} accessibilityRole="button" accessibilityLabel="Open the newsstand">
      <View style={styles.card}>
        {/* Gradient background (handoff: linear-gradient(120deg,#16181d,#141722)). */}
        <Svg style={StyleSheet.absoluteFill} pointerEvents="none">
          <Defs>
            <LinearGradient id="doormat" x1="0" y1="0" x2="1" y2="0.6">
              <Stop offset="0" stopColor="#16181d" />
              <Stop offset="1" stopColor="#141722" />
            </LinearGradient>
          </Defs>
          <Rect x="0" y="0" width="100%" height="100%" fill="url(#doormat)" rx={16} />
        </Svg>

        {/* Animated sheen streak. */}
        <Animated.View
          pointerEvents="none"
          style={[
            styles.sheen,
            {
              opacity: sheen.interpolate({inputRange: [0, 0.2, 0.8, 1], outputRange: [0, 0.5, 0.5, 0]}),
              transform: [{translateX: sheen.interpolate({inputRange: [0, 1], outputRange: [-80, 340]})}, {rotate: '18deg'}],
            },
          ]}
        />

        <View style={styles.fan}>
          {fan.map((cover, i) => (
            <View key={i} style={[styles.mini, {transform: [{rotate: ROT[i] ?? '0deg'}], marginLeft: i === 0 ? 0 : -14, zIndex: fan.length - i}]}>
              <Cover cover={cover} width={MW} height={MH} />
            </View>
          ))}
          {fan.length === 0 && <View style={[styles.mini, styles.miniEmpty]} />}
        </View>

        <View style={styles.text}>
          <Text style={styles.title}>{timeAwareTitle(hour)}</Text>
          <Text style={styles.count}>{countLine} · tap to read</Text>
        </View>

        <Text style={styles.chev}>›</Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  wrap: {position: 'absolute', top: 96, left: 12, right: 12, zIndex: 40},
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: 'rgba(79,142,236,0.38)',
    paddingVertical: 12,
    paddingHorizontal: 14,
    overflow: 'hidden',
    backgroundColor: '#141722',
  },
  sheen: {position: 'absolute', top: -20, width: 60, height: 140, backgroundColor: 'rgba(255,255,255,0.10)'},
  fan: {flexDirection: 'row', width: MW * 2, height: MH, alignItems: 'center'},
  mini: {width: MW, height: MH, borderRadius: 6, overflow: 'hidden', shadowColor: '#000', shadowOpacity: 0.5, shadowRadius: 4, shadowOffset: {width: 0, height: 2}, elevation: 4},
  miniEmpty: {backgroundColor: '#22242c'},
  text: {flex: 1, marginLeft: 14},
  title: {color: '#f5f5f7', fontSize: 15, fontWeight: '600', fontFamily: 'Georgia'},
  count: {color: '#98989e', fontSize: 12, marginTop: 2},
  chev: {color: '#4f8eec', fontSize: 22, marginLeft: 6},
});
