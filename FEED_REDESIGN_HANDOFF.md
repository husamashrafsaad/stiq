# Feed Redesign — Handoff & Root‑Cause Analysis

**Goal:** a *pixel‑faithful* React Native port of the `Stiq Feed.html` mockup (feed, both post shapes,
post detail, comments, embeds, author's note, composer).

**Audience:** whoever continues this work (human or agent).

**Honest framing:** the first passes got the *structure* and most *values* right, but the result still
"feels like the old design language" in places. That is **not** a list of stray wrong numbers — it is a
predictable consequence of *how* the port was done. This document explains the structural reasons and
prescribes structural fixes, so the next pass converges instead of chasing one‑pixel patches forever.

---

## 0. TL;DR

Hand‑translating CSS px values into React Native cannot produce a pixel match, because the **rendering
substrate is different and was never controlled**:

1. **Fonts differ** (mockup = Segoe UI / system‑ui on the reviewer's desktop; RN Android = Roboto). Same
   px → different apparent size, weight, and spacing. *This is the dominant cause, and it's why "16 should
   be 17" — the reviewer is visually compensating for Roboto looking smaller.*
2. **Android adds `includeFontPadding`** and uses a different line‑box model, so vertical rhythm and
   apparent text height drift even when `lineHeight` px matches.
3. **`color-mix(in oklab,…)` was approximated** with naive rgba alpha; the real mixed colors differ.
4. **Emoji are used as icons** (💬 🔗 📌 ✏️). Android renders Noto Color Emoji; the mockup renders the
   desktop emoji set — different shapes, sizes, and baselines. This is most of why embeds, notes, and
   footers "look different."
5. **No single source of truth and no visual‑diff loop** — values were transcribed by hand into many
   StyleSheets and verified by eyeballing screenshots, so drift is invisible until someone notices.

The fix is to **make the substrate deterministic** (bundle fonts, kill font padding), **extract tokens
from the mockup instead of hand‑typing them**, **replace emoji with vector icons**, and **add a
pixel‑diff harness** so "looks off" becomes a measurable number. Details below.

---

## 1. Current status

Working and verified on device (Samsung R5CW41A60JP, debug APK):

- List‑style feed, article + tweet cards, sort bar with persistence, pinned composer.
- Post detail (article + tweet), author's note, comments with nested collapse / Read‑more / Author badge.
- Reference embeds (`nevent` / `note` / **`naddr` articles**) render as cards and **navigate on tap**.
- Inline link chips + Open/Cancel dialog; `tsc` clean; Jest 507/507.

Still diverging from the mockup (reviewer feedback): **font**, **post‑embed look**, **author‑note look**,
and a **body text that reads one step too small** ("17 not 16"). Sections 3–4 explain why and how to close
each.

---

## 2. Why pixel‑parity keeps slipping — structural diagnosis

> The mockup is HTML/CSS rendered by Blink with the reviewer's desktop fonts. The app is RN/Yoga +
> Android's text engine + Roboto. **Porting the *numbers* without porting the *rendering conditions*
> guarantees a near‑miss.** Every root cause below is one uncontrolled rendering condition.

### A. Fonts — the dominant cause
- Mockup stack: `-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, system-ui, sans-serif`; wordmark
  `Georgia` serif. On the reviewer's **Windows Chrome** that resolves to **Segoe UI** (and Georgia). On
  **Android** the app gets **Roboto** (and Noto Serif for the wordmark).
- Roboto vs Segoe UI have different cap‑height, x‑height, stroke contrast, and advance widths. **The same
  `fontSize` renders visibly smaller/lighter in Roboto.** That is almost certainly why 16 px "should be
  17": the reviewer is compensating for the font, not correcting the spec.
- Consequence: **chasing px values is chasing a moving target.** Until the font is pinned, every screen
  will need ad‑hoc +1 px nudges that then look wrong on a different device.

**Structural fix:** bundle the actual fonts as RN assets and pin `fontFamily` everywhere via a typography
module. Two honest options:
  - *Match the reviewer's reference exactly* → bundle a Segoe‑like family (e.g. **Inter**, which is metric‑
    similar to the desktop system‑ui look) + a Georgia‑like serif (e.g. **PT Serif** / **Source Serif**),
    and **re‑export the mockup HTML with the same bundled font** so both sides are identical and
    reproducible.
  - *Honor the design's "system font" intent* → accept Roboto on Android (correct per spec) and tell the
    reviewer the desktop look isn't the on‑device target. (They've indicated they want the *look* copied,
    so option 1 is the likely answer.)

### B. Android `includeFontPadding` + line‑box model
- RN `<Text>` on Android defaults to `includeFontPadding: true`, adding ascent/descent padding above and
  below glyphs. CSS has no equivalent; CSS distributes leading symmetrically inside `line-height`.
- Net effect: RN text blocks are taller and sit lower than the CSS equivalent even when `lineHeight`
  matches — so paragraph rhythm, the author‑note box, and comment spacing all read slightly "off."

**Structural fix:** set `includeFontPadding: false` (and `textAlignVertical: 'center'` where vertically
centering) on a **shared Text default**, and derive `lineHeight` from the bundled font. Do this once,
globally, not per component.

### C. `color-mix(in oklab,…)` resolved by hand
- The label tints and the link underline use `color-mix(in oklab, <c> 15/42%, transparent)`. RN has no
  `color-mix`, so they were approximated as `rgba(<c>, 0.15)`. **oklab mixing is perceptual, not linear
  sRGB**, so the result differs. Measured deltas from the mockup's *computed* values:

  | label | hand‑approx (used) | mockup actual (oklab) |
  |---|---|---|
  | insight bg | `rgba(111,144,192,0.15)` | `rgba(114,141,195,0.149)` |
  | question bg | `rgba(155,140,198,0.15)` | `rgba(154,141,201,0.149)` |
  | discussion bg | `rgba(111,171,144,0.15)` | `rgba(114,168,141,0.149)` |

  Small, but exactly the kind of "I can't name it but it's off" difference.

**Structural fix:** never hand‑mix. **Read the resolved sRGB straight out of the mockup** (canvas pixel
readback of `getComputedStyle`) and hardcode the exact values into the tokens module (see §4.2, §5).

### D. Emoji used as iconography
- UI glyphs `💬 🔗 📌 ✏️ 🎙️ ✅ 🚩` are color emoji. Android = Noto Color Emoji; the mockup = the desktop
  emoji set. They differ in shape, color, weight, **and baseline/advance**, which throws off alignment in
  the footer (💬), the author's note (📌 / ✏️), and the link bubble — i.e. precisely the "embeds and
  author's notes look different" complaint.
- `✦` (U+2726) is a *text* glyph, not emoji, so it's consistent — keep it.

**Structural fix:** introduce an **SVG icon set** (react‑native‑svg, already a dependency) for chat,
link, pin, pencil, mic, flag, check; size/position them deterministically. Reserve emoji only where the
design genuinely wants emoji (none of the chrome does).

### E. Hand‑transcription + no single source of truth
- Values were typed into ~8 StyleSheets by hand. Two failure modes: (1) transcription drift, and (2) the
  "source of truth" (the mockup) is itself **platform‑variant** (its fonts/emoji depend on who opens it),
  so there isn't a fixed target to transcribe.

**Structural fix:** one generated `tokens.ts` extracted from the mockup (a script, not a person), and a
**pinned mockup** (bundled font) so the target is reproducible. Components read tokens; nobody types
`14.5` again.

### F. No deterministic verification loop
- Verification was "screenshot the phone, eyeball it, patch." That can't catch sub‑pixel/color/spacing
  drift and doesn't converge.

**Structural fix:** a **pixel‑diff harness** — render each RN screen at 390 px wide, screenshot, and diff
against a screenshot of the pinned mockup at the same width; output a per‑region diff %. Turns "looks
off" into a number and a heat‑map.

### G. CSS idioms with no 1:1 RN equivalent
Each of these required a manual judgment call; each is a divergence source. They should be centralized
into primitives, not re‑decided per component:

| CSS in mockup | RN reality | Correct structural handling |
|---|---|---|
| inline `.link-chip` in text flow | RN needs nested `<Text onPress>` | a single `<LinkText>` primitive |
| `-webkit-line-clamp` | `numberOfLines` (no fade) | wrapper that sets `numberOfLines` |
| `letter-spacing: -0.01em` | RN `letterSpacing` is **px** | convert em→px at the token level |
| `::before { content:"✓ " }` | no pseudo‑elements | render the "✓ " in JS |
| `border-bottom` underline (0.42 alpha, sub‑px) | RN `textDecoration*` (no thickness) | accept underline + exact color token |
| `text-wrap: pretty` / hyphenation | not supported | accept; or manual width tuning |
| `gap` + `flex` quirks | Yoga differences | verify via the diff harness |
| 1px borders at DPR | `0.667px` in CSS, `1dp` in RN | accept (both are "hairline") |

---

## 3. The three current complaints → root causes

1. **"The font is not identical."** → Root cause **A** (and it's also *upstream of #4 below*). No amount of
   px tuning fixes this; bundle the font. Until then, treat every size complaint as font‑induced.

2. **"Post embeds look different."** The embed *box and text values are actually correct* (verified
   against the mockup: title 14.5/600, snip 13/19.5, kind 10/700/0.7, avatar 16, name 11.5, padding
   11×13, left rail 3 px `#4f8eec`, radius 10). What differs is therefore **font (A)** + **the avatar
   gradient/name being data‑derived** (no display name → an `npub` shows where the mockup shows a name) +
   **emoji baselines nearby (D)**. Fix A and D; confirm the rest with the diff harness.

3. **"Author's notes look different."** Real, found deltas:
   - **Empty‑note text color is `#f5f5f7` in the mockup, not muted gray.** (In the mockup the element
     carries both `.note-body` and `.note-empty`; by CSS source order `.note-body`'s `color: var(--text)`
     wins.) The app currently renders it `textMuted` — a genuine, fixable error.
   - 📌 / ✏️ emoji shape + baseline (root cause **D**).
   - Left rail 2.96 px vs 3 (sub‑pixel, ignore) and overall **font (A)**.

4. **"Message text should be 17, not 16."** The only 16‑px body in the spec is `.phead` (a *title‑less,
   long* feed post body: `16px / 500 / line-height 1.45`). Two possibilities, both structural:
   - It's the **font‑metric symptom** (A/B): Roboto at 16 looks like Segoe at ~15, so the reviewer wants
     +1. Fixing the substrate removes the urge. **Do not bump to 17 before fixing fonts** — you'll then be
     1 px too large everywhere on a device that renders the spec font.
   - Or it's an intentional spec override. If so it's a one‑line token change — but confirm *which element*
     (article body is already 17 and correct; tweet body is 18.5).

---

## 4. Structural remediation plan (in order; each phase is independently shippable)

### Phase 1 — make the substrate deterministic *(do this first; it moves the needle most)*
- Bundle fonts (sans + serif) as RN assets; create `src/ui/typography.ts` exporting `fontFamily`
  weights; replace every `fontWeight`/system‑font reliance with explicit bundled families.
- Add a global `<Text>`/`<TextInput>` default with `includeFontPadding: false` (Android) — e.g. a small
  `AppText` wrapper or `Text.defaultProps` shim — and route components through it.
- Re‑export the mockup with the bundled sans/serif so the *reference* is reproducible.

### Phase 2 — token‑extraction pipeline (kill hand‑transcription)
- A script (`scripts/extract-tokens.mjs`) loads the mockup over `http://localhost`, walks the elements,
  and dumps `getComputedStyle` for every design element — **with colors resolved to sRGB via canvas pixel
  readback** (so oklab/color‑mix become concrete) and **em→px conversions done**. Emit `src/ui/tokens.ts`.
- Components import tokens; no literal px/colors in component files.
- (The exact extraction snippet is in the Appendix; §5 is a first extracted snapshot you can paste now.)

### Phase 3 — icon system (replace emoji)
- Add `src/ui/icons/` SVG components (chat, link, pin, pencil, mic, flag, check) sized from tokens; swap
  the emoji in PostCard footer, RefEmbed, the note, the composer, and the link bubble. Keep `✦` as text.

### Phase 4 — primitives that consume tokens
- `<LinkText>` (inline link chip + dialog), `<Eyebrow>` (uppercase label runs), `<Label>` (post‑type
  chip), `<RefEmbed>`, `<AuthorNote>`. Each encodes one CSS idiom from §2.G *once*. Components compose
  primitives instead of re‑deriving styles.

### Phase 5 — visual‑diff verification harness
- Script: render RN screens (Storybook/RN‑web or on‑device `adb screencap`) at 390 px, screenshot, and
  `pixelmatch` against the pinned mockup screenshots; emit per‑screen diff % + diff images into
  `artifacts/`. Gate "done" on a diff threshold, not on eyeballing.

---

## 5. Ground‑truth token reference (extracted from the mockup, sRGB‑resolved)

> Authoritative px / weight / line‑height(px) / letter‑spacing / color. Use these verbatim; do not
> re‑derive. (`personal`/`fun` label bgs were not on‑screen during extraction — recompute with the
> Appendix script.)

**Palette:** bg `#111111` · surface `#1c1c1e` · surfaceAlt `#161618` · surfaceHover `#242426` · border
`#2c2c2e` · borderLight `#3a3a3c` · accent `#4f8eec` · accentPressed `#3970c2` · accentSoft
`rgba(78,144,238,0.18)` · onAccent `#ffffff` · text `#f5f5f7` · text‑2 `#98989e` · text‑3 `#6c6c70` ·
link `#9ec6ff` · tag‑bg `#203149`.

**Label tints (resolved):** insight `#6f90c0` / bg `rgba(114,141,195,0.149)` · question `#9b8cc6` / bg
`rgba(154,141,201,0.149)` · discussion `#6fab90` / bg `rgba(114,168,141,0.149)` · personal `#c79583` /
bg ≈`rgba(…,0.15)` · fun `#bfa75e` / bg ≈`rgba(…,0.15)`.

**Feed:** card pad `17/16/16`, border‑bottom 1 `#2c2c2e`, transparent bg.
- `ptitle` 17 / 700 / 21.76 / −0.3 / `#f5f5f7`
- `psnip` 14.5 / 400 / 22.475 / normal / `#98989e`
- `phead` 16 / 500 / 23.2 / −0.1 / `#f5f5f7`  *(the "16 vs 17" element)*
- `tw-text` 18.5 / 400 / 26.825 / −0.2 / `#f5f5f7`
- footer `replies` 13.5 / 600 / `#f5f5f7`; `cmt` 13 / `#6c6c70`
- `tags.topics .t` 12.5 / 500 / `#6c6c70`
- `who .name` 13 / 600 / `#98989e`; `who .npub` 11 / mono / `#6c6c70`
- `votepill` (ghost) transparent, pad 6, 13 px `#98989e`; on → bg `accentSoft`, `#4f8eec`

**Detail:** `pv-post` pad `20/20/22`, border‑bottom 1.
- `post-title` 27 / 700 / 31.86 / −0.27 / mb 16
- byline gap 11, mb 20, avatar 38; `by-name` 15 / 600; `by-sub` 12 / mono / `#6c6c70`
- `article-body` 17 / 29.24 (1.72) / −0.05 / `#f5f5f7`; **`<p>` margin‑bottom 15**
- `dt-text` 22 / ~31.2 (1.42) / −0.3; `dt-meta` avatar 22, name 12/600, sub 11/mono
- **no vote element exists in the detail** (confirmed)

**Author's note:** wrap pad 20; box bg `#161618`, border `#2c2c2e`, left rail 3 `#4f8eec`, radius 10,
pad `15/17/16`. `note-label` 11 / 700 / 0.99 ls / `#4f8eec`; `note-edit` 13 / 600 / `#4f8eec` / pad
`4/10`; `note-body` 17 / 25.5 / `#f5f5f7`; **`note-empty` 17 / italic / `#f5f5f7`** (not muted);
`note-foot` 12 / `#6c6c70` / mt 11.

**Comments:** `comment` pad `14/0`, gap 11, avatar 34 (thread 28); `name` 15/600 (thread 14); `when` 12 /
`#6c6c70`; `op-badge` 10/700/`#4f8eec`/bg accentSoft/radius 4/pad `2/6`; `text` 15 / 23.25 (1.55) /
`#f5f5f7`; meta gap 16, mt 10; `act.like` 13 / `#98989e`; `thread` mt 12, pad‑left 16, left rail 2
`#2c2c2e`; `show-more` 13 / 600 / `#4f8eec`; `thread-toggle` 12.5 / 600 / `#98989e`.

**Ref‑embed:** box pad `11/13`, radius 10, left rail 3 `#4f8eec`, bg `#161618`, mt 12; `re-kind` 10 / 700
/ 0.7 / `#4f8eec`; `re-where` 11 / `#6c6c70`; `re-title` 14.5 / 600 / 18.85; `re-snip` 13 / 19.5 /
2‑line clamp; `re-av` 16; `re-name` 11.5 / `#6c6c70`.

**Link chip:** color `#9ec6ff`, weight 500, underline `rgba(157,198,255,0.42)`, icon 0.82 em.
**Link dialog (`.dlg`):** maxW 340, radius 16, bg `#1c1c1e`; eyebrow 10/700/0.8/`#6c6c70`; title 16/600;
url 12.5 mono `#9ec6ff` on `#161618`; buttons 15/600 (cancel `#98989e`, open `#4f8eec`); backdrop
`rgba(0,0,0,0.55)`, pad 28.

---

## 6. What is already correct — do **not** redo

- Information architecture & layout of feed, detail, comments, composer, sort bar, header.
- The px/weight/line‑height values in §5 are already in the code and match the mockup (the *substrate*,
  not the values, is the problem).
- `naddr`/`nevent`/`note` embed resolution + tap‑to‑navigate (incl. comment → root thread).
- Sort persistence; inline link → dialog flow; removal of the detail vote pill; 15 px article paragraphs.

---

## 7. Known concrete deltas to fix regardless of substrate work
- Author‑note **empty** text color → `#f5f5f7` (currently muted).
- Label tint backgrounds → exact resolved sRGB from §5.
- Link‑underline color → `rgba(157,198,255,0.42)`.

---

## Appendix — token extraction snippet (run against the mockup over http://)

```js
// Serve the folder (python -m http.server), open Stiq Feed.html, then run in the page console.
const cv = document.createElement('canvas'); cv.width = cv.height = 2;
const ctx = cv.getContext('2d');
const sRGB = (c) => { ctx.clearRect(0,0,2,2); ctx.fillStyle = c; ctx.fillRect(0,0,2,2);
  const d = ctx.getImageData(0,0,1,1).data; return `rgba(${d[0]}, ${d[1]}, ${d[2]}, ${(d[3]/255).toFixed(3)})`; };
const tok = (sel, props) => { const el = document.querySelector(sel); if (!el) return null;
  const s = getComputedStyle(el); const o = {};
  props.forEach(p => o[p] = /color|background|fill|border.*Color/i.test(p) ? sRGB(s[p]) : s[p]); return o; };
// example: tok('.note-empty', ['fontSize','lineHeight','color','fontStyle'])
```

Pair with `adb exec-out screencap -p` on the device and `pixelmatch` to produce the diff harness in §4.5.

---

*Bottom line: stop tuning px against a Roboto render of a Segoe‑designed mockup. Pin the font, kill
`includeFontPadding`, extract tokens (resolved colors), swap emoji for SVG, and diff against a pinned
reference. After that, the remaining work is small and measurable.*
