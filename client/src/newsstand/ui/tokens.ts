/**
 * Newsstand design tokens (design_handoff_newsstand README "Design Tokens").
 * Dark theme, matching Stiq core surfaces. System fonts only (per the design system: no bundled
 * icon fonts — emoji glyphs for icons); the four display faces (Archivo/Libre Baskerville/Space
 * Mono) are RN-linked assets scoped to covers + mono chrome, referenced by family name here.
 */
export const T = {
  bg: '#111111',
  surface: '#1c1c1e',
  surfaceAlt: '#161618',
  border: '#2c2c2e',
  borderLight: '#3a3a3c',
  text: '#f5f5f7',
  textDim: '#98989e',
  textFaint: '#6c6c70',
  accent: '#4f8eec',
  accentSoft: 'rgba(79,142,236,0.18)',
  success: '#4caf80',
  warning: '#c9a227',
} as const;

export const RADIUS = {
  chip: 9,
  pill: 12,
  doormat: 16,
  sheet: 22,
} as const;

/** Font families. Space Mono for datelines/signatures/registers; serif for wordmark/greetings. */
export const FONT = {
  serif: 'Georgia',
  mono: 'Space Mono',
  archivoBlack: 'Archivo Black',
  archivoNarrow: 'Archivo Narrow',
  baskerville: 'Libre Baskerville',
} as const;

/** Global motion easing from the handoff (cubic-bezier(.3,.72,0,1)) as an Easing-friendly tuple. */
export const EASING = [0.3, 0.72, 0, 1] as const;

/** Time-aware doormat/notification title (BACKEND.md §9): device-local hour only. */
export function timeAwareTitle(hour: number): string {
  return hour >= 17 || hour < 4 ? "Tonight's post" : "Today's post";
}
