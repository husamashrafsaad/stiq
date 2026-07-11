/**
 * Procedural cover renderer — a token-for-token port of the prototype's issuer covers
 * (design_files/newsstand/covers.css + covers.js). Each issuer owns its whole canvas; the six
 * templates map 1:1 to the six publications:
 *   starfield → Aphelion (cosmic gradient + drift + twinkle, serif)
 *   mast-photo → Nightjar (noir, Archivo Narrow caps, duotone photo band)
 *   numbers-station → Cold Harbor (LIGHT paper telegram, Space Mono, red stamp)
 *   almanac → Rootwork (LIGHT warm zine, Libre Baskerville, sun + seeds)
 *   tape → Static Fuzz (acid, Archivo Black, pink strip)
 *   plain-letter → The Quiet Post (near-white, tiny centred Baskerville, fleur)
 *
 * The em-model (covers.css): every value is expressed in em against ONE font-size base per render
 * size — `big`(22) full-bleed on the stand, `sm`(9) fan/archive card, `xs`(3.4) doormat sliver — and
 * every position is a % of the cover box. So a single template renders identically at every scale.
 *
 * A cover is ALWAYS a named template + typed params (never issuer HTML), so this is not an injection
 * surface: every string renders as a plain <Text>. Renders with NO download (pillar 1).
 */
import React from 'react';
import {Animated, Easing, StyleSheet, Text, View, type TextStyle, type ViewStyle} from 'react-native';
import Svg, {Circle, Defs, LinearGradient, Pattern, Rect, Stop} from 'react-native-svg';
import type {Cover as CoverData} from '../types';
import {COVER_EM, FONT, type CoverSize} from './tokens';

export interface CoverProps {
  cover: CoverData;
  width: number;
  height: number;
  /** Em-scale class. Defaults to a width heuristic (≥260→big, ≥80→sm, else xs). */
  size?: CoverSize;
  style?: ViewStyle;
}

const AnimatedCircle = Animated.createAnimatedComponent(Circle);

/** Deterministic star field for Aphelion — fixed %/delay so a cover renders identically each time. */
const STARS: ReadonlyArray<readonly [number, number, number]> = [
  // [left%, top%, twinkle-group 0..2]
  [12, 18, 0], [27, 9, 1], [41, 24, 2], [55, 12, 0], [68, 7, 1], [80, 20, 2], [90, 33, 0],
  [8, 40, 1], [34, 44, 2], [62, 38, 0], [86, 49, 1], [15, 58, 2], [46, 63, 0], [73, 55, 1],
  [90, 66, 2], [22, 74, 0], [52, 82, 1], [70, 71, 2],
];

export function Cover({cover, width, height, size, style}: CoverProps): React.JSX.Element {
  const {template, params} = cover;
  const sizeClass: CoverSize = size ?? (width >= 260 ? 'big' : width >= 80 ? 'sm' : 'xs');
  const F = COVER_EM[sizeClass]; // font-size base (px) for this render size
  const em = (x: number): number => x * F; // covers.css em → px
  const animated = sizeClass !== 'xs'; // twinkle/drift only where perceptible

  const root: ViewStyle = {
    width,
    height,
    borderRadius: Math.min(14, width * 0.06),
    overflow: 'hidden',
    position: 'relative',
  };

  const org = params.org ?? '';
  const label = params.label ?? '';
  const title = params.title ?? '';

  switch (template) {
    // ── Aphelion ──────────────────────────────────────────────────────────────────────────────
    case 'starfield':
      return (
        <View style={[root, style]}>
          <AphelionGradient width={width} height={height} animated={animated} />
          {animated && <Twinkle width={width} height={height} />}
          {/* veil: linear-gradient(to top, rgba(4,6,18,.82) 8%, transparent 55%) */}
          <Svg width={width} height={height} style={StyleSheet.absoluteFill} pointerEvents="none">
            <Defs>
              <LinearGradient id="aphveil" x1="0" y1="1" x2="0" y2="0">
                <Stop offset="0.08" stopColor="#040612" stopOpacity={0.82} />
                <Stop offset="0.55" stopColor="#040612" stopOpacity={0} />
              </LinearGradient>
            </Defs>
            <Rect x="0" y="0" width={width} height={height} fill="url(#aphveil)" />
          </Svg>
          <View style={{position: 'absolute', left: '8%', right: '8%', bottom: '8%'}}>
            <Text style={txt({fontSize: em(0.75), letterSpacing: em(0.75) * 0.22, color: 'rgba(255,255,255,0.8)', fontWeight: '700'})} numberOfLines={1}>
              {`${org} · ${label}`.toUpperCase()}
            </Text>
            <Text style={txt({fontFamily: FONT.serif, fontSize: em(1.75), lineHeight: em(1.75) * 1.02, color: '#fff', fontWeight: '700', marginTop: em(0.4)})} numberOfLines={3}>
              {title}
            </Text>
            {!!params.subtitle && (
              <Text style={txt({fontFamily: FONT.serif, fontSize: em(0.8), color: 'rgba(255,255,255,0.72)', marginTop: em(0.55), fontStyle: 'italic'})} numberOfLines={2}>
                {params.subtitle}
              </Text>
            )}
          </View>
        </View>
      );

    // ── Nightjar ──────────────────────────────────────────────────────────────────────────────
    case 'mast-photo':
      return (
        <View style={[root, {backgroundColor: '#0d0d10'}, style]}>
          {/* mast: top6% left/right7%, Archivo Narrow 700 caps .8em ls .3em */}
          <View style={{position: 'absolute', top: '6%', left: '7%', right: '7%', flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline'}}>
            <Text style={txt({fontFamily: FONT.archivoNarrowBold, fontSize: em(0.8), letterSpacing: em(0.8) * 0.3, color: '#e8e6e1'})}>
              {org.toUpperCase()}
            </Text>
            <Text style={txt({fontFamily: FONT.archivoNarrowBold, fontSize: em(0.8), letterSpacing: em(0.8) * 0.3, color: '#e8e6e1'})}>
              {label.toUpperCase()}
            </Text>
          </View>
          {/* img: top16% h34%, 45° duotone stripe band, centred mono note */}
          <View style={{position: 'absolute', top: '16%', left: '7%', right: '7%', height: '34%', backgroundColor: '#1a1a20', alignItems: 'center', justifyContent: 'center', overflow: 'hidden'}}>
            <Svg width="100%" height="100%" style={StyleSheet.absoluteFill}>
              <Defs>
                <Pattern id="njrband" patternUnits="userSpaceOnUse" width={16} height={16} patternTransform="rotate(45)">
                  <Rect x={0} y={0} width={8} height={16} fill="#1c1c22" />
                  <Rect x={8} y={0} width={8} height={16} fill="#15151a" />
                </Pattern>
              </Defs>
              <Rect x="0" y="0" width="100%" height="100%" fill="url(#njrband)" />
            </Svg>
            <Text style={txt({fontFamily: FONT.mono, fontSize: em(0.65), color: '#6a6a72'})} numberOfLines={1}>
              [ {params.photoNote ?? ''} ]
            </Text>
          </View>
          {/* rule at 51% */}
          <View style={{position: 'absolute', top: '51%', left: '7%', right: '7%', height: 1, backgroundColor: 'rgba(232,230,225,0.3)'}} />
          {/* ttl: top54%, Archivo Narrow 700 2.2em caps */}
          <Text
            style={[txt({fontFamily: FONT.archivoNarrowBold, fontSize: em(2.2), lineHeight: em(2.2) * 0.95, letterSpacing: em(2.2) * 0.01, color: '#f2f0eb'}), {position: 'absolute', top: '54%', left: '7%', right: '7%', textTransform: 'uppercase'}]}
            numberOfLines={2}>
            {title}
          </Text>
          {!!params.subtitle && (
            <Text style={[txt({fontSize: em(0.75), color: '#8f8f96', lineHeight: em(0.75) * 1.45}), {position: 'absolute', bottom: '7%', left: '7%', right: '7%'}]} numberOfLines={2}>
              {params.subtitle}
            </Text>
          )}
        </View>
      );

    // ── Cold Harbor (LIGHT) ─────────────────────────────────────────────────────────────────────
    case 'numbers-station': {
      const groups = params.groups ?? [];
      return (
        <View style={[root, {backgroundColor: '#ece7db'}, style]}>
          {/* frame2: inset5% 1.5px #191919 */}
          <View style={{position: 'absolute', top: '5%', left: '5%', right: '5%', bottom: '5%', borderWidth: 1.5, borderColor: '#191919'}} />
          {/* hd: top9% left/right10%, mono .7em 700, bottom-border */}
          <View style={{position: 'absolute', top: '9%', left: '10%', right: '10%', flexDirection: 'row', justifyContent: 'space-between', borderBottomWidth: 1.5, borderBottomColor: '#191919', paddingBottom: em(0.7)}}>
            <Text style={txt({fontFamily: FONT.monoBold, fontSize: em(0.7), color: '#191919'})} numberOfLines={1}>{org.toUpperCase()}</Text>
            <Text style={txt({fontFamily: FONT.monoBold, fontSize: em(0.7), color: '#191919'})} numberOfLines={1}>{label.toUpperCase()}</Text>
          </View>
          {/* num: top26%, mono .72em ls .28em lh2 #3c3c3c */}
          <Text style={[txt({fontFamily: FONT.mono, fontSize: em(0.72), lineHeight: em(0.72) * 2, color: '#3c3c3c', letterSpacing: em(0.72) * 0.28}), {position: 'absolute', top: '26%', left: '10%', right: '10%'}]} numberOfLines={3}>
            {groups.map(gp => gp.split('').join(' ')).join(' · ')}
          </Text>
          {/* ttl: bottom22%, mono 700 1.55em caps */}
          <Text style={[txt({fontFamily: FONT.monoBold, fontSize: em(1.55), lineHeight: em(1.55) * 1.12, color: '#191919', textTransform: 'uppercase'}), {position: 'absolute', bottom: '22%', left: '10%', right: '10%'}]} numberOfLines={3}>
            {title}
          </Text>
          {/* stamp: bottom8% left10%, mono .62em, red bordered, rotate -3deg */}
          <View style={{position: 'absolute', bottom: '8%', left: '10%', borderWidth: 1.5, borderColor: '#b33a2b', paddingVertical: em(0.4), paddingHorizontal: em(0.8), transform: [{rotate: '-3deg'}]}}>
            <Text style={txt({fontFamily: FONT.monoBold, fontSize: em(0.62), color: '#b33a2b', letterSpacing: em(0.62) * 0.12})}>RECEIVED · VERIFIED</Text>
          </View>
        </View>
      );
    }

    // ── Rootwork (LIGHT) ────────────────────────────────────────────────────────────────────────
    case 'almanac': {
      const disc = width * 0.34; // .sun width:34%, aspect 1
      const gap = em(0.28);
      const ring = em(0.09); // #2a4433 extends .37em; the visible dark ring past the .28em bg gap
      return (
        <View style={[root, {backgroundColor: '#f2ecd9'}, style]}>
          {/* sun: top8% centred; gold disc + bg gap + dark ring (box-shadow rings) */}
          <View style={{position: 'absolute', top: '8%', left: '50%', marginLeft: -(disc / 2 + gap + ring), width: disc + 2 * (gap + ring), height: disc + 2 * (gap + ring), borderRadius: (disc + 2 * (gap + ring)) / 2, backgroundColor: '#2a4433', alignItems: 'center', justifyContent: 'center'}}>
            <View style={{width: disc + 2 * gap, height: disc + 2 * gap, borderRadius: (disc + 2 * gap) / 2, backgroundColor: '#f2ecd9', alignItems: 'center', justifyContent: 'center'}}>
              <View style={{width: disc, height: disc, borderRadius: disc / 2, backgroundColor: '#e0b13e'}} />
            </View>
          </View>
          {/* arc: top34% centred italic Baskerville .78em */}
          {!!params.subtitle && (
            <Text style={[txt({fontFamily: FONT.baskervilleItalic, fontSize: em(0.78), color: '#77683d'}), {position: 'absolute', top: '34%', left: '12%', right: '12%', textAlign: 'center'}]} numberOfLines={2}>
              {params.subtitle}
            </Text>
          )}
          {/* ttl: top44% centred Baskerville 700 1.8em */}
          <Text style={[txt({fontFamily: FONT.baskervilleBold, fontSize: em(1.8), lineHeight: em(1.8) * 1.1, color: '#2a4433', textAlign: 'center'}), {position: 'absolute', top: '44%', left: '8%', right: '8%'}]} numberOfLines={3}>
            {title}
          </Text>
          {/* seeds: bottom16%, five teardrops */}
          <View style={{position: 'absolute', bottom: '16%', left: 0, right: 0, flexDirection: 'row', justifyContent: 'center'}}>
            {[0, 1, 2, 3, 4].map(i => (
              <View key={i} style={{width: em(0.5), height: em(0.8), marginHorizontal: em(0.35), backgroundColor: '#2a4433', borderTopLeftRadius: em(0.44), borderTopRightRadius: em(0.44), borderBottomLeftRadius: em(0.22), borderBottomRightRadius: em(0.22)}} />
            ))}
          </View>
          {/* org: bottom7% centred caps .68em ls .3em */}
          <Text style={[txt({fontSize: em(0.68), letterSpacing: em(0.68) * 0.3, fontWeight: '700', color: '#2a4433', textTransform: 'uppercase'}), {position: 'absolute', bottom: '7%', left: 0, right: 0, textAlign: 'center'}]} numberOfLines={1}>
            {org} · {label}
          </Text>
        </View>
      );
    }

    // ── Static Fuzz ─────────────────────────────────────────────────────────────────────────────
    case 'tape': {
      // titleHtml stacks the title one word per line with the LAST word in hot pink (#ff4dc4) over
      // the #ccff00 rest (covers.css `.cov-stf .ttl em`). Word-stacking reproduces the prototype's
      // "Tape / Hiss / Summer" set from the plain title.
      const words = title.split(/\s+/).filter(Boolean);
      return (
        <View style={[root, {backgroundColor: '#0a0a0a'}, style]}>
          {/* bars: top band 12% of vertical bars */}
          <View style={{position: 'absolute', top: 0, left: 0, right: 0, height: '12%', flexDirection: 'row', overflow: 'hidden'}}>
            <TapeBars width={width} em={em} />
          </View>
          {/* ttl: top22% Archivo Black 2.3em caps #ccff00, stacked, last word pink */}
          <Text style={[txt({fontFamily: FONT.archivoBlack, fontSize: em(2.3), lineHeight: em(2.3) * 0.92, color: '#ccff00', textTransform: 'uppercase'}), {position: 'absolute', top: '22%', left: '6%', right: '6%'}]} numberOfLines={4}>
            {words.map((wd, i) => (
              <Text key={i} style={i === words.length - 1 ? {color: '#ff4dc4'} : undefined}>
                {wd}
                {i < words.length - 1 ? '\n' : ''}
              </Text>
            ))}
          </Text>
          {/* strip: bottom20% full-bleed pink bar, rotate -4deg */}
          {!!params.strip && (
            <View style={{position: 'absolute', bottom: '20%', left: '-10%', right: '-10%', backgroundColor: '#ff4dc4', paddingVertical: em(0.5), transform: [{rotate: '-4deg'}], overflow: 'hidden'}}>
              <Text style={txt({fontFamily: FONT.archivoBlack, fontSize: em(0.72), color: '#0a0a0a', letterSpacing: em(0.72) * 0.18, textTransform: 'uppercase'})} numberOfLines={1}>
                {params.strip}
              </Text>
            </View>
          )}
          {/* org: bottom7% left6% Space Mono .68em */}
          <Text style={[txt({fontFamily: FONT.mono, fontSize: em(0.68), color: '#88aa88', letterSpacing: em(0.68) * 0.14}), {position: 'absolute', bottom: '7%', left: '6%'}]} numberOfLines={1}>
            {org.toUpperCase()} — {label.toUpperCase()}
          </Text>
        </View>
      );
    }

    // ── The Quiet Post (near-white) ─────────────────────────────────────────────────────────────
    case 'plain-letter':
    default:
      return (
        <View style={[root, {backgroundColor: '#fbfaf7'}, style]}>
          {/* hair: inset7% 1px #d9d6cd */}
          <View style={{position: 'absolute', top: '7%', left: '7%', right: '7%', bottom: '7%', borderWidth: 1, borderColor: '#d9d6cd'}} />
          {/* c: vertically centred column */}
          <View style={{position: 'absolute', top: 0, bottom: 0, left: '12%', right: '12%', alignItems: 'center', justifyContent: 'center'}}>
            <Text style={txt({fontFamily: FONT.baskerville, fontSize: em(0.66), letterSpacing: em(0.66) * 0.4, color: '#9a968b', textTransform: 'uppercase', textAlign: 'center'})} numberOfLines={1}>
              {org}
            </Text>
            <Text style={txt({fontFamily: FONT.baskerville, fontSize: em(1.35), lineHeight: em(1.35) * 1.4, color: '#2b2b2b', marginTop: em(1.2), textAlign: 'center'})} numberOfLines={4}>
              {title}
            </Text>
            <Text style={txt({fontSize: em(0.8), color: '#9a968b', marginTop: em(1.4)})}>❧</Text>
          </View>
          {!!params.foot && (
            <Text style={[txt({fontFamily: FONT.baskervilleItalic, fontSize: em(0.62), color: '#9a968b', textAlign: 'center'}), {position: 'absolute', bottom: '9.5%', left: 0, right: 0}]} numberOfLines={2}>
              {params.foot}
            </Text>
          )}
        </View>
      );
  }
}

/** covers.css `.cov-aph` — 155° drifting cosmic gradient (covdrift 15s). */
function AphelionGradient({width, height, animated}: {width: number; height: number; animated: boolean}): React.JSX.Element {
  // 155° CSS gradient direction → SVG objectBoundingBox coords (dir = (sin155, -cos155)).
  const drift = React.useRef(new Animated.Value(0)).current;
  React.useEffect(() => {
    if (!animated) {return undefined;}
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(drift, {toValue: 1, duration: 7500, easing: Easing.inOut(Easing.ease), useNativeDriver: true}),
        Animated.timing(drift, {toValue: 0, duration: 7500, easing: Easing.inOut(Easing.ease), useNativeDriver: true}),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [animated, drift]);
  // Oversized gradient layer nudged diagonally so bg-position drift never exposes an edge.
  const pad = 0.18;
  const gw = width * (1 + pad);
  const gh = height * (1 + pad);
  const tx = drift.interpolate({inputRange: [0, 1], outputRange: [-(width * pad) * 0.6, 0]});
  const ty = drift.interpolate({inputRange: [0, 1], outputRange: [0, -(height * pad) * 0.6]});
  return (
    <Animated.View style={[StyleSheet.absoluteFill, {transform: [{translateX: tx}, {translateY: ty}]}]} pointerEvents="none">
      <Svg width={gw} height={gh}>
        <Defs>
          <LinearGradient id="aphgrad" x1={0.289} y1={0.047} x2={0.711} y2={0.953}>
            <Stop offset="0" stopColor="#0b1738" />
            <Stop offset="0.38" stopColor="#3a2a7e" />
            <Stop offset="0.70" stopColor="#b23f7f" />
            <Stop offset="1" stopColor="#f0a85c" />
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width={gw} height={gh} fill="url(#aphgrad)" />
      </Svg>
    </Animated.View>
  );
}

/** covers.css `.cov-aph .tw i` — twinkling stars (covtw 3s), three phase groups. */
function Twinkle({width, height}: {width: number; height: number}): React.JSX.Element {
  const phase = [React.useRef(new Animated.Value(0)).current, React.useRef(new Animated.Value(0)).current, React.useRef(new Animated.Value(0)).current];
  React.useEffect(() => {
    const loops = phase.map((v, i) =>
      Animated.loop(
        Animated.sequence([
          Animated.delay(i * 900),
          Animated.timing(v, {toValue: 1, duration: 1500, easing: Easing.inOut(Easing.ease), useNativeDriver: true}),
          Animated.timing(v, {toValue: 0, duration: 1500, easing: Easing.inOut(Easing.ease), useNativeDriver: true}),
        ]),
      ),
    );
    loops.forEach(l => l.start());
    return () => loops.forEach(l => l.stop());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <Svg width={width} height={height} style={StyleSheet.absoluteFill} pointerEvents="none">
      {STARS.map(([x, y, g], i) => (
        <AnimatedCircle
          key={i}
          cx={(x / 100) * width}
          cy={(y / 100) * height}
          r={(phase[g] ?? phase[0]!).interpolate({inputRange: [0, 1], outputRange: [0.6, 1.25]})}
          fill="#ffffff"
          opacity={(phase[g] ?? phase[0]!).interpolate({inputRange: [0, 1], outputRange: [0.15, 0.95]})}
        />
      ))}
    </Svg>
  );
}

/** covers.css `.cov-stf .bars` — repeating 90° yellow bars over a 1.9em period. */
function TapeBars({width, em}: {width: number; em: (x: number) => number}): React.JSX.Element {
  const period = em(1.9);
  const count = Math.ceil(width / period) + 1;
  const segs: React.JSX.Element[] = [];
  for (let i = 0; i < count; i++) {
    // #ccff00 0→.5em, transparent .5→.9em, #ccff00 .9→1.1em, transparent 1.1→1.9em
    segs.push(<View key={`${i}a`} style={{width: em(0.5), backgroundColor: '#ccff00'}} />);
    segs.push(<View key={`${i}b`} style={{width: em(0.4)}} />);
    segs.push(<View key={`${i}c`} style={{width: em(0.2), backgroundColor: '#ccff00'}} />);
    segs.push(<View key={`${i}d`} style={{width: em(0.8)}} />);
  }
  return <View style={{flexDirection: 'row', height: '100%'}}>{segs}</View>;
}

/** Base text style: no default margins, tight rendering. */
function txt(extra: TextStyle): TextStyle {
  return {includeFontPadding: false, ...extra};
}
