/**
 * GradientAvatar — a gradient that IS the identity. Rendered with react-native-svg, so each avatar
 * is a SINGLE GPU-backed native view drawing a true linear/radial gradient: high quality (smooth,
 * no banding) AND cheap (one view, not a grid of ~36 plain Views). Pass an explicit `gradient`
 * spec, or a `seed` (pubkey/handle) to derive a stable one.
 */
import React, {useId, useMemo} from 'react';
import {StyleSheet, View, type StyleProp, type ViewStyle} from 'react-native';
import Svg, {Defs, LinearGradient, RadialGradient, Rect, Stop} from 'react-native-svg';
import {gradientFromSeed, normalizeHex, type GradientSpec} from '../media/gradient';
import {colors} from './theme';

export interface GradientAvatarProps {
  /** Explicit gradient spec. Takes precedence over `seed`. */
  gradient?: GradientSpec | null;
  /** Seed (pubkey/handle) used to derive a stable gradient when no spec is given. */
  seed?: string;
  size?: number;
  /** Corner radius. Defaults to a full circle (size/2); pass a number for rounded-square (channels). */
  radius?: number;
  /** Adds a subtle separating halo (used on overlapping/over-surface placements). */
  ring?: boolean;
  /** Deprecated (was grid resolution); ignored now that rendering is vector. */
  resolution?: number;
  style?: StyleProp<ViewStyle>;
}

// gradientFromSeed is deterministic per seed but not free — cache it once per pubkey for the session.
const _specCache = new Map<string, GradientSpec>();
function resolveSpec(gradient: GradientSpec | null | undefined, seed: string): GradientSpec {
  if (gradient) return gradient;
  let spec = _specCache.get(seed);
  if (!spec) { spec = gradientFromSeed(seed); _specCache.set(seed, spec); }
  return spec;
}

/** Evenly-spaced SVG <Stop>s for a stop list. */
function offsetFor(i: number, n: number): number {
  return n <= 1 ? 0 : i / (n - 1);
}

export const GradientAvatar = React.memo(function GradientAvatar({
  gradient,
  seed = '',
  size = 32,
  radius,
  ring = false,
  style,
}: GradientAvatarProps): React.JSX.Element {
  const spec = resolveSpec(gradient, seed);
  const corner = radius ?? size / 2;
  // Unique, stable gradient id for <Defs> (sanitised — useId() can contain ':').
  const gid = `g${useId().replace(/[^a-zA-Z0-9_]/g, '')}`;

  const stops = useMemo(() => {
    const list = (spec.stops.length ? spec.stops : ['#3a4150', '#222834']).map(normalizeHex);
    return list.map((color, i) => (
      <Stop key={i} offset={offsetFor(i, list.length)} stopColor={color} />
    ));
  }, [spec.stops]);

  // Linear axis from the CSS-style angle (0° = up, clockwise), projected onto the unit box.
  const rad = ((spec.angle ?? 135) * Math.PI) / 180;
  const dx = Math.sin(rad);
  const dy = -Math.cos(rad);
  const x1 = 0.5 - dx * 0.5;
  const y1 = 0.5 - dy * 0.5;
  const x2 = 0.5 + dx * 0.5;
  const y2 = 0.5 + dy * 0.5;

  const avatar = (
    <View style={[{width: size, height: size}, style]} accessibilityLabel="identity gradient">
      <Svg width={size} height={size}>
        <Defs>
          {spec.type === 'radial' ? (
            // Mirrors the design's `radial-gradient(circle at 30% 28%, …)`.
            <RadialGradient id={gid} cx="0.3" cy="0.28" r="1.0" fx="0.3" fy="0.28">
              {stops}
            </RadialGradient>
          ) : (
            <LinearGradient id={gid} x1={x1} y1={y1} x2={x2} y2={y2}>
              {stops}
            </LinearGradient>
          )}
        </Defs>
        <Rect x={0} y={0} width={size} height={size} rx={corner} ry={corner} fill={`url(#${gid})`} />
      </Svg>
    </View>
  );

  if (!ring) return avatar;

  return (
    <View
      style={[
        styles.ring,
        {width: size + 6, height: size + 6, borderRadius: (size + 6) / 2},
      ]}>
      {avatar}
    </View>
  );
});

const styles = StyleSheet.create({
  ring: {
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.borderLight,
    backgroundColor: colors.bg,
  },
});
