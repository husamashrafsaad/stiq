/**
 * Icon — renders an emoji as a crisp, colorful Twemoji SVG (via react-native-svg).
 *
 * The design uses emoji as functional icons. Instead of the OS emoji font (which differs per
 * device) or a bundled emoji font, we render the flat Twemoji SVG artwork as a true vector — sharp
 * at any size, identical on every device. Use for the color-emoji glyphs (💬 📌 🔗 🖼️ 📊 🔖 👁️ 🔕
 * 🚩 ✅ 🔍 …). Text symbols (✦ ⋯ › ↑ ↓ ← ▸ ▾ ✕ ✓) stay as plain <Text>.
 *
 * `name` is the emoji character itself (e.g. <Icon name="💬" />). Unknown glyphs render nothing.
 *
 * NOTE: an <Icon> is an <Svg> (a View), so — unlike a text glyph — it CANNOT be nested inside a
 * <Text>. Place it as a sibling of the label in a flex row, not inside the text run.
 */
import React from 'react';
import {SvgXml} from 'react-native-svg';
import type {StyleProp, ViewStyle} from 'react-native';
import {TWEMOJI} from './twemojiData';

// Normalize to a VS16-insensitive lookup: '⚠' and '⚠️' (and 🖼️/👁️/🎙️/✏️ with or without the
// U+FE0F variation selector) all resolve to the same SVG, regardless of how the caller spells it.
const strip = (s: string): string => s.replace(/️/g, '');
const SVG: Record<string, string> = {};
for (const [k, v] of Object.entries(TWEMOJI)) SVG[strip(k)] = v;

// NOTE: the comment/ideas glyph (💬) is deliberately NOT rendered through <Icon>. It is drawn as
// the OS-native emoji via a plain <Text>💬</Text> at every call site (PostCard, MainScreen detail,
// ChannelView, ProfileScreen) — that is what Claude's clients and the mockup render. Icon stays for
// the functional one-tone glyphs that benefit from a crisp, device-independent vector.

export interface IconProps {
  /** The emoji character to render (e.g. "💬"). */
  name: string;
  /** Square size in px (default 16). */
  size?: number;
  style?: StyleProp<ViewStyle>;
}

export function Icon({name, size = 16, style}: IconProps): React.JSX.Element | null {
  const xml = SVG[strip(name)];
  if (!xml) return null;
  return <SvgXml xml={xml} width={size} height={size} style={style} />;
}

/** True when we have a Twemoji SVG for this glyph (lets callers decide row-vs-inline). */
export function hasIcon(name: string): boolean {
  return Boolean(SVG[strip(name)]);
}
