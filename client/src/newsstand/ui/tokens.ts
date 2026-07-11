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

/**
 * Font families. The four display faces are OFL TTFs bundled as RN assets (client/assets/fonts +
 * android/app/src/main/assets/fonts) so the covers render in the intended faces (design_handoff
 * method step 6). IMPORTANT — RN Android resolves an `assets/fonts` face by FILENAME:
 * `fonts/<fontFamily><_bold?><_italic?>.ttf`. Our files are `SpaceMono-Regular.ttf`,
 * `LibreBaskerville-Bold.ttf`, … so each face is referenced by its EXACT file base name and the text
 * MUST NOT also set fontWeight/fontStyle (that would make RN look for a non-existent `_bold` file and
 * silently fall back). One family constant per real file → the real face loads deterministically.
 *
 * `serif` is the RN GENERIC serif (Noto Serif on Android, Times on iOS): Georgia is unavailable on
 * Android and `fontFamily:'Georgia'` falls back to sans — the generic keeps the Georgia slots
 * (Aphelion/Rootwork·no, wordmark, greeting, sheet title) a real serif; it may carry weight/italic.
 */
export const FONT = {
  serif: 'serif',
  mono: 'SpaceMono-Regular',
  monoBold: 'SpaceMono-Bold',
  archivoBlack: 'ArchivoBlack-Regular',
  archivoNarrow: 'ArchivoNarrow-Regular',
  archivoNarrowBold: 'ArchivoNarrow-Bold',
  baskerville: 'LibreBaskerville-Regular',
  baskervilleBold: 'LibreBaskerville-Bold',
  baskervilleItalic: 'LibreBaskerville-Italic',
} as const;

/**
 * Cover em-scale base (covers.css: `.cov{font-size:13px}` with `.big{22} .sm{9} .xs{3.4}`). Every
 * cover value is expressed in em against ONE of these three font-sizes, so a single cover template
 * renders full-bleed on the stand (`big`), as a fan/archive card (`sm`) and as a doormat sliver
 * (`xs`). Positions stay in % of the cover box. Mirrors the prototype's "issuer owns its whole
 * canvas, all type scales in em" model exactly.
 */
export const COVER_EM = {big: 22, sm: 9, xs: 3.4} as const;
export type CoverSize = keyof typeof COVER_EM;

/** Global motion easing from the handoff (cubic-bezier(.3,.72,0,1)) as an Easing-friendly tuple. */
export const EASING = [0.3, 0.72, 0, 1] as const;

/** Time-aware doormat/notification title (BACKEND.md §9): device-local hour only. */
export function timeAwareTitle(hour: number): string {
  return hour >= 17 || hour < 4 ? "Tonight's post" : "Today's post";
}
