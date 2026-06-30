/**
 * GradientMaker — craft your identity gradient. Now a full colour picker: a saturation/value square
 * + hue slider (native react-native-svg, draggable), direct hex-code entry, and a large swatch
 * palette. Linear/radial toggle, angle presets, shuffle. Controlled via `value`/`onChange`.
 */
import React, {useEffect, useMemo, useRef, useState} from 'react';
import {
  PanResponder,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type LayoutChangeEvent,
} from 'react-native';
import Svg, {Defs, LinearGradient, Rect, Stop} from 'react-native-svg';
import {
  hexToHsv,
  hslToHex,
  hsvToHex,
  isCompleteHex,
  normalizeHex,
  randomGradient,
  type GradientSpec,
} from '../media/gradient';
import {GradientAvatar} from './GradientAvatar';
import {colors, radius, space, type as typeScale, weight} from './theme';

/** A large, hue-spanning palette: fine hue steps across three value bands, plus neutrals. */
const PALETTE: string[] = (() => {
  const out: string[] = [];
  for (const l of [66, 52, 38]) {
    for (let h = 0; h < 360; h += 20) out.push(hslToHex(h, 78, l));
  }
  out.push('#ffffff', '#d6d6db', '#98989e', '#5a5a60', '#2c2c2e', '#000000');
  return out;
})();

const ANGLES = [0, 45, 90, 135, 180, 225, 270, 315];
const HUE_STOPS = ['#ff0000', '#ffff00', '#00ff00', '#00ffff', '#0000ff', '#ff00ff', '#ff0000'];

// ── Saturation/Value square ──────────────────────────────────────────────────────
function SVSquare({
  hue,
  sat,
  val,
  onChange,
  uid,
}: {
  hue: number;
  sat: number;
  val: number;
  onChange: (s: number, v: number) => void;
  uid: string;
}): React.JSX.Element {
  const size = useRef({w: 0, h: 0});
  const [, force] = useState(0);
  const handleRef = useRef<(x: number, y: number) => void>(() => {});
  handleRef.current = (x, y) => {
    const {w, h} = size.current;
    if (w <= 0 || h <= 0) return;
    onChange(Math.max(0, Math.min(1, x / w)), Math.max(0, Math.min(1, 1 - y / h)));
  };
  const responder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: e => handleRef.current(e.nativeEvent.locationX, e.nativeEvent.locationY),
      onPanResponderMove: e => handleRef.current(e.nativeEvent.locationX, e.nativeEvent.locationY),
    }),
  ).current;
  const onLayout = (e: LayoutChangeEvent): void => {
    size.current = {w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height};
    force(n => n + 1);
  };
  const {w, h} = size.current;
  return (
    <View style={sq.square} onLayout={onLayout} {...responder.panHandlers}>
      <Svg style={StyleSheet.absoluteFill} viewBox="0 0 100 100" preserveAspectRatio="none">
        <Defs>
          <LinearGradient id={`${uid}-sat`} x1="0" y1="0" x2="1" y2="0">
            <Stop offset="0" stopColor="#ffffff" />
            <Stop offset="1" stopColor={hsvToHex(hue, 1, 1)} />
          </LinearGradient>
          <LinearGradient id={`${uid}-val`} x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor="#000000" stopOpacity={0} />
            <Stop offset="1" stopColor="#000000" stopOpacity={1} />
          </LinearGradient>
        </Defs>
        <Rect width="100" height="100" rx="3" ry="3" fill={`url(#${uid}-sat)`} />
        <Rect width="100" height="100" rx="3" ry="3" fill={`url(#${uid}-val)`} />
      </Svg>
      {w > 0 && (
        <View
          pointerEvents="none"
          style={[sq.thumb, {left: sat * w - 9, top: (1 - val) * h - 9, backgroundColor: hsvToHex(hue, sat, val)}]}
        />
      )}
    </View>
  );
}

// ── Hue slider ───────────────────────────────────────────────────────────────────
function HueSlider({hue, onChange, uid}: {hue: number; onChange: (h: number) => void; uid: string}): React.JSX.Element {
  const width = useRef(0);
  const [, force] = useState(0);
  const handleRef = useRef<(x: number) => void>(() => {});
  handleRef.current = x => {
    if (width.current <= 0) return;
    onChange(Math.max(0, Math.min(360, (x / width.current) * 360)));
  };
  const responder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: e => handleRef.current(e.nativeEvent.locationX),
      onPanResponderMove: e => handleRef.current(e.nativeEvent.locationX),
    }),
  ).current;
  const onLayout = (e: LayoutChangeEvent): void => {
    width.current = e.nativeEvent.layout.width;
    force(n => n + 1);
  };
  const w = width.current;
  return (
    <View style={sq.hue} onLayout={onLayout} {...responder.panHandlers}>
      <Svg style={StyleSheet.absoluteFill} viewBox="0 0 100 100" preserveAspectRatio="none">
        <Defs>
          <LinearGradient id={`${uid}-hue`} x1="0" y1="0" x2="1" y2="0">
            {HUE_STOPS.map((c, i) => (
              <Stop key={c} offset={i / (HUE_STOPS.length - 1)} stopColor={c} />
            ))}
          </LinearGradient>
        </Defs>
        <Rect width="100" height="100" rx="6" ry="6" fill={`url(#${uid}-hue)`} />
      </Svg>
      {w > 0 && <View pointerEvents="none" style={[sq.hueThumb, {left: (hue / 360) * w - 9}]} />}
    </View>
  );
}

export interface GradientMakerProps {
  value: GradientSpec;
  onChange: (next: GradientSpec) => void;
  previewSize?: number;
}

export function GradientMaker({value, onChange, previewSize = 120}: GradientMakerProps): React.JSX.Element {
  const [activeStop, setActiveStop] = useState(0);
  const uid = useMemo(() => `gm${Math.floor(Math.random() * 1e9).toString(36)}`, []);
  const stops = value.stops.map(normalizeHex);
  const activeColor = normalizeHex(value.stops[activeStop] ?? '#888888');
  const hsv = useMemo(() => hexToHsv(activeColor), [activeColor]);

  const [hexDraft, setHexDraft] = useState(activeColor);
  useEffect(() => { setHexDraft(activeColor); }, [activeColor]);

  const update = (next: Partial<GradientSpec>): void => onChange({...value, ...next});
  const setStop = (i: number, color: string): void => {
    const next = [...value.stops];
    next[i] = color;
    update({stops: next});
  };
  const setActive = (color: string): void => setStop(activeStop, color);
  const addStop = (): void => {
    if (value.stops.length >= 3) return;
    update({stops: [...value.stops, value.stops[value.stops.length - 1]!]});
    setActiveStop(value.stops.length);
  };
  const removeStop = (i: number): void => {
    if (value.stops.length <= 2) return;
    update({stops: value.stops.filter((_, j) => j !== i)});
    setActiveStop(0);
  };

  const onHexChange = (text: string): void => {
    const t = text.startsWith('#') ? text : `#${text}`;
    setHexDraft(t);
    if (isCompleteHex(t)) setActive(normalizeHex(t));
  };

  return (
    <View style={s.wrap}>
      {/* Live preview + shuffle */}
      <View style={s.previewCol}>
        <GradientAvatar gradient={value} size={previewSize} ring />
        <Pressable style={s.shuffle} onPress={() => onChange(randomGradient())}>
          <Text style={s.shuffleText}>🎲  Shuffle</Text>
        </Pressable>
      </View>

      {/* Stops */}
      <Text style={s.sectionLabel}>COLORS</Text>
      <View style={s.stopRow}>
        {stops.map((c, i) => (
          <View key={i} style={s.stopWrap}>
            <Pressable
              onPress={() => setActiveStop(i)}
              style={[s.stop, {backgroundColor: c}, i === activeStop && s.stopActive]}
              accessibilityLabel={`color stop ${i + 1}`}
            />
            {value.stops.length > 2 && (
              <Pressable style={s.stopRemove} onPress={() => removeStop(i)} hitSlop={6} accessibilityLabel="remove color">
                <Text style={s.stopRemoveText}>×</Text>
              </Pressable>
            )}
          </View>
        ))}
        {value.stops.length < 3 && (
          <Pressable style={s.stopAdd} onPress={addStop} accessibilityLabel="add color">
            <Text style={s.stopAddText}>+</Text>
          </Pressable>
        )}
      </View>

      {/* Picker: saturation/value square + hue slider */}
      <SVSquare
        hue={hsv.h}
        sat={hsv.s}
        val={hsv.v}
        uid={uid}
        onChange={(sNew, vNew) => setActive(hsvToHex(hsv.h, sNew, vNew))}
      />
      <HueSlider hue={hsv.h} uid={uid} onChange={hNew => setActive(hsvToHex(hNew, hsv.s, hsv.v))} />

      {/* Hex entry */}
      <View style={s.hexRow}>
        <View style={[s.hexSwatch, {backgroundColor: activeColor}]} />
        <TextInput
          style={s.hexInput}
          value={hexDraft}
          onChangeText={onHexChange}
          autoCapitalize="characters"
          autoCorrect={false}
          maxLength={7}
          placeholder="#RRGGBB"
          placeholderTextColor={colors.textMuted}
          accessibilityLabel="hex colour code"
        />
      </View>

      {/* Swatch palette */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.palette}>
        {PALETTE.map(c => (
          <Pressable
            key={c}
            onPress={() => setActive(c)}
            style={[s.swatch, {backgroundColor: c}, c === activeColor && s.swatchActive]}
            accessibilityLabel={`pick ${c}`}
          />
        ))}
      </ScrollView>

      {/* Style toggle */}
      <Text style={s.sectionLabel}>STYLE</Text>
      <View style={s.segment}>
        {(['linear', 'radial'] as const).map(t => (
          <Pressable
            key={t}
            style={[s.segmentBtn, value.type === t && s.segmentBtnActive]}
            onPress={() => update({type: t})}>
            <Text style={[s.segmentText, value.type === t && s.segmentTextActive]}>
              {t === 'linear' ? 'Linear' : 'Radial'}
            </Text>
          </Pressable>
        ))}
      </View>

      {/* Angle (linear only) */}
      {value.type === 'linear' && (
        <>
          <Text style={s.sectionLabel}>ANGLE</Text>
          <View style={s.angleRow}>
            {ANGLES.map(a => (
              <Pressable
                key={a}
                style={[s.angleChip, (value.angle ?? 135) === a && s.angleChipActive]}
                onPress={() => update({angle: a})}>
                <Text style={[s.angleText, (value.angle ?? 135) === a && s.angleTextActive]}>{a}°</Text>
              </Pressable>
            ))}
          </View>
        </>
      )}
    </View>
  );
}

const sq = StyleSheet.create({
  square: {width: '100%', height: 170, borderRadius: 4, overflow: 'hidden', borderWidth: 1, borderColor: colors.border},
  thumb: {
    position: 'absolute',
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 2,
    borderColor: '#ffffff',
  },
  hue: {width: '100%', height: 22, borderRadius: 6, overflow: 'hidden', marginTop: space.md},
  hueThumb: {
    position: 'absolute',
    top: -2,
    width: 18,
    height: 26,
    borderRadius: 5,
    borderWidth: 2,
    borderColor: '#ffffff',
    backgroundColor: 'transparent',
  },
});

const s = StyleSheet.create({
  wrap: {gap: space.lg},
  previewCol: {alignItems: 'center', gap: space.md},
  shuffle: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderColor: colors.borderLight,
    borderWidth: 1,
    borderRadius: radius.pill,
    paddingHorizontal: space.lg,
    paddingVertical: 7,
  },
  shuffleText: {color: colors.textSecondary, fontSize: typeScale.caption, fontWeight: weight.semibold},

  sectionLabel: {
    fontSize: typeScale.micro,
    color: colors.textMuted,
    fontWeight: weight.bold,
    letterSpacing: 0.8,
  },

  stopRow: {flexDirection: 'row', alignItems: 'center', gap: space.md},
  stopWrap: {position: 'relative'},
  stop: {width: 38, height: 38, borderRadius: 19, borderWidth: 2, borderColor: colors.surface},
  stopActive: {borderColor: colors.accent},
  stopRemove: {
    position: 'absolute',
    top: -5,
    right: -5,
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.borderLight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stopRemoveText: {color: colors.textMuted, fontSize: 12, lineHeight: 14},
  stopAdd: {
    width: 38,
    height: 38,
    borderRadius: 19,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: colors.borderLight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stopAddText: {color: colors.textMuted, fontSize: 22, lineHeight: 24},

  hexRow: {flexDirection: 'row', alignItems: 'center', gap: space.md},
  hexSwatch: {width: 38, height: 38, borderRadius: radius.sm, borderWidth: 1, borderColor: colors.border},
  hexInput: {
    flex: 1,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    backgroundColor: colors.surfaceAlt,
    color: colors.textPrimary,
    fontFamily: 'monospace',
    fontSize: typeScale.body,
    letterSpacing: 1,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
  },

  palette: {gap: space.sm, paddingVertical: 2},
  swatch: {width: 30, height: 30, borderRadius: 15, borderWidth: 1, borderColor: colors.border},
  swatchActive: {borderWidth: 2, borderColor: colors.accent},

  segment: {
    flexDirection: 'row',
    gap: 4,
    padding: 4,
    backgroundColor: colors.surfaceAlt,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
  },
  segmentBtn: {flex: 1, paddingVertical: 7, borderRadius: radius.sm, alignItems: 'center'},
  segmentBtnActive: {backgroundColor: colors.surface},
  segmentText: {fontSize: typeScale.caption, color: colors.textMuted, fontWeight: weight.semibold},
  segmentTextActive: {color: colors.textPrimary},

  angleRow: {flexDirection: 'row', flexWrap: 'wrap', gap: space.sm},
  angleChip: {
    paddingHorizontal: space.md,
    paddingVertical: 6,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  angleChipActive: {borderColor: colors.accent, backgroundColor: colors.accentSoft},
  angleText: {fontSize: typeScale.caption, color: colors.textSecondary, fontFamily: 'monospace'},
  angleTextActive: {color: colors.accent, fontWeight: weight.semibold},
});
