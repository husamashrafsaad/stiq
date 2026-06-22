/**
 * Design tokens (the "Telegram-like, fun" language from the reference screenshots).
 *
 * The app has no UI library and historically hardcoded colors per StyleSheet. New and
 * touched screens pull from here so the palette, spacing, radii and type scale stay
 * consistent. Migrate hardcoded values opportunistically — this is not a big-bang refactor.
 */

export const colors = {
  /** App background. */
  bg: '#0b0b0b',
  /** Card / raised surface. */
  surface: '#161616',
  /** Input / inset surface. */
  surfaceAlt: '#111111',
  /** Slightly lifted surface (pressed pills, headers). */
  surfaceHover: '#1d1d1d',

  border: '#222222',
  borderLight: '#2a2a2a',

  /** Primary accent — buttons, active tabs, Send (the blue from the mockups). */
  accent: '#3b82f6',
  accentPressed: '#2b5fac',
  onAccent: '#ffffff',

  textPrimary: '#f2f2f2',
  textSecondary: '#8a8a8a',
  textMuted: '#6a6a6a',

  /** Tag chips. */
  link: '#9ecbff',
  tagBg: '#1f2b3a',

  success: '#4caf80',
  successBg: '#14361f',
  warning: '#c9a227',
  warningBg: '#2a2010',
  danger: '#d4504e',
  dangerBg: '#3a1f1f',
} as const;

export const space = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
} as const;

export const radius = {
  sm: 6,
  md: 10,
  lg: 14,
  pill: 999,
} as const;

export const type = {
  title: 27,
  heading: 22,
  subheading: 18,
  body: 17,
  label: 15,
  caption: 13,
  micro: 11,
} as const;

export const weight = {
  regular: '400',
  medium: '500',
  semibold: '600',
  bold: '700',
} as const;

export const theme = {colors, space, radius, type, weight} as const;
export type Theme = typeof theme;
