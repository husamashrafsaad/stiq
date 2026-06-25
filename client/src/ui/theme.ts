/**
 * Design tokens — the visual language of the app.
 *
 * Two palettes: dark (default) and light. All screens reference `colors` via the
 * `useTheme()` hook so a single preference toggle re-skins everything.
 *
 * Screens that still hardcode colours should migrate opportunistically.
 */
import React, {createContext, useContext, useState, type ReactNode} from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';

// ── Palettes ─────────────────────────────────────────────────────────────────

export const darkColors = {
  bg: '#111111',
  surface: '#1c1c1e',
  surfaceAlt: '#161618',
  surfaceHover: '#242426',

  border: '#2c2c2e',
  borderLight: '#3a3a3c',

  accent: '#3b82f6',
  accentPressed: '#2b5fac',
  accentSoft: 'rgba(59,130,246,0.18)',
  onAccent: '#ffffff',

  textPrimary: '#f5f5f7',
  textSecondary: '#98989e',
  textMuted: '#6c6c70',

  link: '#9ecbff',
  tagBg: '#1f2b3a',

  success: '#4caf80',
  successBg: '#14361f',
  warning: '#c9a227',
  warningBg: '#2a2010',
  danger: '#d4504e',
  dangerBg: '#3a1f1f',
} as const;

export const lightColors = {
  bg: '#f2f2f7',
  surface: '#ffffff',
  surfaceAlt: '#e5e5ea',
  surfaceHover: '#d1d1d6',

  border: '#c6c6c8',
  borderLight: '#d1d1d6',

  accent: '#2563eb',
  accentPressed: '#1d4ed8',
  accentSoft: 'rgba(37,99,235,0.16)',
  onAccent: '#ffffff',

  textPrimary: '#1c1c1e',
  textSecondary: '#636366',
  textMuted: '#8e8e93',

  link: '#2563eb',
  tagBg: '#dbeafe',

  success: '#16a34a',
  successBg: '#dcfce7',
  warning: '#b45309',
  warningBg: '#fef3c7',
  danger: '#dc2626',
  dangerBg: '#fee2e2',
} as const;

// Structural union so both palettes satisfy it (required because `as const` creates distinct literal types)
export type Palette = Record<keyof typeof darkColors, string>;

// Default export — dark palette (backwards-compatible; screens using `colors` directly still work)
export const colors: Palette = darkColors;

// ── Spacing / radii / type scale ─────────────────────────────────────────────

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

// ── Theme context ─────────────────────────────────────────────────────────────

export type ColorMode = 'dark' | 'light';

const STORAGE_KEY = 'stiq_color_mode';

interface ThemeContextValue {
  colorMode: ColorMode;
  colors: Palette;
  setColorMode: (mode: ColorMode) => void;
}

const ThemeContext = createContext<ThemeContextValue>({
  colorMode: 'dark',
  colors: darkColors,
  setColorMode: () => {},
});

export function ThemeProvider({children}: {children: ReactNode}): React.JSX.Element {
  const [colorMode, setColorModeState] = useState<ColorMode>('dark');

  const setColorMode = (mode: ColorMode): void => {
    setColorModeState(mode);
    void AsyncStorage.setItem(STORAGE_KEY, mode);
  };

  // Load persisted preference on first render
  React.useEffect(() => {
    void AsyncStorage.getItem(STORAGE_KEY).then(stored => {
      if (stored === 'light' || stored === 'dark') setColorModeState(stored);
    });
  }, []);

  const value: ThemeContextValue = {
    colorMode,
    colors: colorMode === 'light' ? lightColors : darkColors,
    setColorMode,
  };

  return React.createElement(ThemeContext.Provider, {value}, children);
}

/** Access the current theme palette and color mode toggle. */
export function useTheme(): ThemeContextValue {
  return useContext(ThemeContext);
}
