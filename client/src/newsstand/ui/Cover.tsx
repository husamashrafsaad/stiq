/**
 * Procedural cover renderer (NEWSSTAND_ARCHITECTURE.md §2, §7.7; design covers.js/covers.css).
 *
 * A cover is ALWAYS a named template + typed params — never issuer HTML — so this component is not
 * an injection surface. Every string is rendered as plain <Text>. The six templates map to the six
 * prototype publications. Renders with NO download, so the stand/fan-hero/doormat/archive show
 * instantly (pillar 1); a bundle download never gates a cover.
 */
import React from 'react';
import {StyleSheet, Text, View, type ViewStyle} from 'react-native';
import Svg, {Circle, Path} from 'react-native-svg';
import type {Cover as CoverData} from '../types';
import {FONT} from './tokens';

export interface CoverProps {
  cover: CoverData;
  width: number;
  height: number;
  style?: ViewStyle;
}

// Deterministic star field (fixed positions so a cover renders identically every time).
const STARS: ReadonlyArray<readonly [number, number]> = [
  [8, 14], [22, 9], [37, 22], [51, 7], [64, 18], [78, 11], [90, 26], [15, 34],
  [44, 38], [70, 33], [86, 44], [12, 55], [30, 61], [58, 52], [82, 63], [26, 78],
  [48, 84], [66, 74], [88, 82], [6, 88], [40, 92], [74, 90],
];

function tint(hex: string | undefined, fallback: string): string {
  return hex ?? fallback;
}

export function Cover({cover, width, height, style}: CoverProps): React.JSX.Element {
  const {template, params} = cover;
  const spine = params.spine;
  const base: ViewStyle = {width, height, borderRadius: Math.min(14, width * 0.06), overflow: 'hidden'};
  const scale = width / 128; // params/type sizes tuned against a 128px reference width
  const fs = (n: number) => Math.max(6, Math.round(n * scale));

  switch (template) {
    case 'starfield':
      return (
        <View style={[base, {backgroundColor: '#0a0a18'}, style]}>
          <Svg width={width} height={height} style={StyleSheet.absoluteFill}>
            {STARS.map(([x, y], i) => (
              <Circle key={i} cx={(x / 100) * width} cy={(y / 100) * height} r={i % 4 === 0 ? 1.4 : 0.8} fill={tint(spine, '#a98bff')} opacity={0.85} />
            ))}
          </Svg>
          <View style={styles.pad}>
            <Text style={[styles.org, {color: tint(spine, '#a98bff'), fontSize: fs(9)}]} numberOfLines={1}>
              {(params.org ?? '').toUpperCase()} · {params.label}
            </Text>
            <View style={{flex: 1}} />
            <Text style={[styles.serifTitle, {fontSize: fs(21), color: '#eae7f5'}]} numberOfLines={3}>
              {params.title}
            </Text>
            {!!params.subtitle && (
              <Text style={[styles.sub, {fontSize: fs(9), color: '#b9b2d6'}]} numberOfLines={2}>
                {params.subtitle}
              </Text>
            )}
          </View>
        </View>
      );

    case 'mast-photo':
      return (
        <View style={[base, {backgroundColor: '#101014'}, style]}>
          <View style={styles.pad}>
            <View style={styles.mastRow}>
              <Text style={[styles.mast, {fontSize: fs(11)}]} numberOfLines={1}>{params.org}</Text>
              <Text style={[styles.mast, {fontSize: fs(9), color: '#8a8f96'}]}>{params.label}</Text>
            </View>
            <View style={[styles.photo, {borderColor: tint(spine, '#33333c')}]}>
              <Text style={styles.photoNote} numberOfLines={2}>{params.photoNote ?? ''}</Text>
            </View>
            <Text style={[styles.serifTitle, {fontSize: fs(18), color: '#dfe2e6'}]} numberOfLines={3}>{params.title}</Text>
            <View style={[styles.rule, {backgroundColor: tint(spine, '#33333c')}]} />
            {!!params.subtitle && <Text style={[styles.sub, {fontSize: fs(8), color: '#9aa0a6'}]} numberOfLines={2}>{params.subtitle}</Text>}
          </View>
        </View>
      );

    case 'numbers-station':
      return (
        <View style={[base, {backgroundColor: '#0c0d0b'}, style]}>
          <View style={[styles.frame, {borderColor: tint(spine, '#ded8c8')}]} />
          <View style={styles.pad}>
            <View style={styles.mastRow}>
              <Text style={[styles.stationHd, {fontSize: fs(8)}]} numberOfLines={1}>{(params.org ?? '').toUpperCase()}</Text>
              <Text style={[styles.stationHd, {fontSize: fs(8)}]}>{(params.label ?? '').toUpperCase()}</Text>
            </View>
            <Text style={[styles.numbers, {fontSize: fs(11), color: tint(spine, '#ded8c8')}]}>
              {(params.groups ?? []).join('  ')}
            </Text>
            <Text style={[styles.serifTitle, {fontSize: fs(17), color: '#d6d2c4', fontFamily: FONT.mono}]} numberOfLines={3}>{params.title}</Text>
            <View style={{flex: 1}} />
            <Text style={[styles.stamp, {color: '#8c8676'}]}>RECEIVED · VERIFIED</Text>
          </View>
        </View>
      );

    case 'almanac':
      return (
        <View style={[base, {backgroundColor: '#141007'}, style]}>
          <Svg width={width} height={height} style={StyleSheet.absoluteFill}>
            <Path d={`M ${width * 0.15} ${height * 0.42} A ${width * 0.35} ${width * 0.35} 0 0 1 ${width * 0.85} ${height * 0.42}`} stroke={tint(spine, '#e0b13e')} strokeWidth={1.5} fill="none" opacity={0.7} />
            <Circle cx={width * 0.5} cy={height * 0.42} r={width * 0.11} fill={tint(spine, '#e0b13e')} opacity={0.9} />
          </Svg>
          <View style={styles.pad}>
            <View style={{flex: 1}} />
            {!!params.subtitle && <Text style={[styles.arc, {fontSize: fs(8), color: '#c8bd9c'}]} numberOfLines={1}>{params.subtitle}</Text>}
            <Text style={[styles.serifTitle, {fontSize: fs(19), color: '#ece3cf'}]} numberOfLines={3}>{params.title}</Text>
            <Text style={[styles.org, {color: tint(spine, '#e0b13e'), fontSize: fs(9)}]}>{params.org} · {params.label}</Text>
          </View>
        </View>
      );

    case 'tape':
      return (
        <View style={[base, {backgroundColor: '#0b0b0b'}, style]}>
          <View style={[styles.bars, {backgroundColor: tint(spine, '#ccff00')}]} />
          <View style={styles.pad}>
            <Text style={[styles.tapeTitle, {fontSize: fs(24), color: tint(spine, '#ccff00')}]} numberOfLines={3}>{params.title}</Text>
            <View style={{flex: 1}} />
            {!!params.strip && <Text style={[styles.strip, {fontSize: fs(8)}]} numberOfLines={1}>{params.strip}</Text>}
            <Text style={[styles.org, {fontSize: fs(9), color: '#eaeaea'}]}>{(params.org ?? '').toUpperCase()} — {(params.label ?? '').toUpperCase()}</Text>
          </View>
        </View>
      );

    case 'plain-letter':
    default:
      return (
        <View style={[base, {backgroundColor: '#f6f4ee'}, style]}>
          <View style={[styles.hairline, {backgroundColor: tint(spine, '#8a7a5c')}]} />
          <View style={[styles.pad, {alignItems: 'center', justifyContent: 'center'}]}>
            <Text style={[styles.qpOrg, {fontSize: fs(9)}]}>{params.org}</Text>
            <Text style={[styles.qpTitle, {fontSize: fs(16)}]} numberOfLines={4}>{params.title}</Text>
            <Text style={{fontSize: fs(18), color: '#8a7a5c'}}>❧</Text>
            {!!params.foot && <Text style={[styles.foot, {fontSize: fs(7)}]} numberOfLines={2}>{params.foot}</Text>}
          </View>
        </View>
      );
  }
}

const styles = StyleSheet.create({
  pad: {flex: 1, padding: 12},
  org: {letterSpacing: 1, fontFamily: FONT.mono},
  serifTitle: {fontFamily: FONT.serif, fontWeight: '600', lineHeight: undefined},
  sub: {marginTop: 4, fontStyle: 'italic'},
  mastRow: {flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center'},
  mast: {color: '#dfe2e6', fontFamily: FONT.baskerville, letterSpacing: 0.5},
  photo: {flex: 1, borderWidth: 1, marginVertical: 8, alignItems: 'center', justifyContent: 'center', backgroundColor: '#16161c'},
  photoNote: {color: '#5f6570', fontSize: 8, fontStyle: 'italic', textAlign: 'center', paddingHorizontal: 6},
  rule: {height: 1, marginVertical: 5, opacity: 0.5},
  frame: {position: 'absolute', top: 6, left: 6, right: 6, bottom: 6, borderWidth: 1, opacity: 0.5},
  stationHd: {color: '#b6b1a1', fontFamily: FONT.mono, letterSpacing: 1},
  numbers: {fontFamily: FONT.mono, marginVertical: 8, letterSpacing: 1},
  stamp: {fontFamily: FONT.mono, fontSize: 8, letterSpacing: 2},
  arc: {fontStyle: 'italic', marginBottom: 4},
  bars: {position: 'absolute', top: 0, left: 0, right: 0, height: 10, opacity: 0.9},
  tapeTitle: {fontFamily: FONT.archivoBlack, fontWeight: '900', textTransform: 'uppercase', marginTop: 14, lineHeight: undefined},
  strip: {color: '#9a9a9a', fontFamily: FONT.mono, marginBottom: 6},
  hairline: {position: 'absolute', top: 10, left: 12, right: 12, height: 1, opacity: 0.5},
  qpOrg: {fontFamily: FONT.mono, color: '#8a7a5c', letterSpacing: 1, marginBottom: 8, textTransform: 'uppercase'},
  qpTitle: {fontFamily: FONT.serif, color: '#1c1a17', textAlign: 'center', marginBottom: 10},
  foot: {position: 'absolute', bottom: 10, fontFamily: FONT.mono, color: '#8a7a5c', textAlign: 'center', letterSpacing: 0.5},
});
