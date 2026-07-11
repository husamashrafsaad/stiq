# Newsstand UI — redo handoff (2026-07-11)

**Status: the presentation-layer redo is DONE and installed on a device.** This document is the
counterpart to `NEWSSTAND_HANDOFF.md` (the post-mortem of the *failed* first attempt). Attempt #1
paraphrased `README.md`/`BACKEND.md` prose into bespoke components and approximated the look; this
redo **ports the prototype token-for-token** from `design_files/` (the authoritative spec). If you
pick this up, read `NEWSSTAND_HANDOFF.md` §1–5 first for *why* fidelity is the acceptance bar, then
this doc for *what is now built* and *what remains*.

The design source of truth (unchanged): the prototype at
`C:\Users\husam\Downloads\Stiq Design System(1)\design_handoff_newsstand\design_files\`
— `STIQ Newsstand Prototype.html` (shell CSS + `:root` tokens), `newsstand/app.js` (behavioural
spec + exact DOM), `newsstand/covers.js` (issuer data + cover DOM), `newsstand/covers.css` (the
cover art). **When a value exists in the prototype, use THAT value.**

---

## 1. What was built (port map — prototype → RN)

Everything below was rewritten against the prototype source rule-for-rule. The **non-visual layers
were kept as-is** (coordinator/store/verify/standSelection/retention/source/fixtures + the native
hermetic viewer `StiqIssueView.kt`) — the redo is a presentation-layer rewrite only.

| Prototype artifact | RN target | Notes |
|---|---|---|
| `covers.css` + `covers.js RENDER` | `src/newsstand/ui/Cover.tsx` | **Full rewrite.** All 6 issuer covers rule-for-rule with the em-model. |
| `app.js renderWelcome` + `.wel/.fan/.fan-c/.wel-reg` | `src/newsstand/ui/NewsstandHome.tsx` | Radial-gradient ground, greeting + mono dateline, fan hero, register-only footer, empty deck. |
| `app.js renderHomeEntry` (doormat) + `.doormat/.dm-*` | `src/newsstand/ui/Doormat.tsx` | **Inline feed-list card** (not an overlay). |
| `app.js renderHomeEntry` (seal) + `.nseal/.nseal-dot` | `src/newsstand/ui/Seal.tsx` **(new)** | **Header icon** (SVG glyph + count badge). |
| `app.js renderStand` + `.st-*`/`#lp-ring` | `src/newsstand/ui/Stand.tsx` | Gesture math kept; chrome + empty state redone. |
| `app.js sheetHTML` + `.sh-*` | `src/newsstand/ui/DetailsSheet.tsx` | Meta line + about + copy matched. |
| `app.js renderArchive` + `.ar-*/.sub-*/.set-*/.switch` | `src/newsstand/ui/Archive.tsx` | **Full rewrite:** underline tabs, custom `.switch`, exact copy. |
| `Prototype.html :root` | `src/newsstand/ui/tokens.ts` | Tokens synced; font strategy changed (see §3). |

### Covers (the visual heart) — `Cover.tsx`
- **Em-model** (`covers.css`): every value is `em × F` where `F = COVER_EM[size]` = `{big:22, sm:9,
  xs:3.4}` (the `.cov`/`.big`/`.sm`/`.xs` font-size steps). Positions are `%` strings. One template
  renders identically full-bleed (`big`), as a fan/archive card (`sm`), and as a doormat sliver
  (`xs`). Callers pass an explicit `size` prop; it also falls back to a width heuristic.
- **Aphelion** (`starfield`): 155° SVG `LinearGradient` (`#0b1738→#3a2a7e→#b23f7f→#f0a85c`) with a
  slow diagonal drift (`covdrift`), 18 twinkling stars in 3 phase groups (`covtw`, opacity **and**
  radius), a bottom veil, and the serif masthead/title/sub.
- **Nightjar** (`mast-photo`): `#0d0d10`, Archivo-Narrow caps mast + title, an SVG diagonal-stripe
  `Pattern` duotone band (fallback bg `#1a1a20`), bracketed mono photo note.
- **Cold Harbor** (`numbers-station`): **LIGHT `#ece7db`**, inner frame, Space-Mono header (uses
  `params.org`, not hardcoded — audit S4), digit-spaced number groups (`4 8 8 0 1 · …`), rotated
  red `RECEIVED · VERIFIED` stamp.
- **Rootwork** (`almanac`): **LIGHT `#f2ecd9`**, gold sun with a bg-gap + dark ring (nested Views),
  italic Baskerville arc, Baskerville title, five teardrop seeds, caps org line.
- **Static Fuzz** (`tape`): `#0a0a0a`/`#ccff00`, top barcode band (Views), Archivo-Black title
  **word-stacked with the last word in `#ff4dc4`** (reproduces `titleHtml`), rotated full-bleed pink
  strip (left-anchored), mono org.
- **The Quiet Post** (`plain-letter`): near-white `#fbfaf7`, hairline inset frame, centred
  Baskerville org/title/❧, italic footer.

### Entry placement (handoff §3 — the non-negotiable that #1 skipped)
The entry now lives **inside the community feed**, not as a floating overlay:
- **Seal** = a header action in `MainScreen` between 🔍 and the avatar (`Seal.tsx`), shown on the
  feed tab when the newsstand is enabled and the doormat is not showing.
- **Doormat** = an inline row inside `MainScreen`'s `feedChrome`, between the sort/tag row and the
  composer (`#doormat-slot` equivalent), shown on the first visit while letters wait.
- Entry logic (`app.js entryMode`): `!visited && pending>0 → doormat`, else `seal`.
- **`AppShell` no longer renders any floating `📰` overlay** — it threads the newsstand entry props
  (`newsstandEnabled/onOpenNewsstand/newsstandPendingCount/newsstandVisited/newsstandTopCovers/
  newsstandHour`) into `MainScreen`. `App.tsx` state/data flow is unchanged.

---

## 2. Fonts (bundled — required for cover fidelity)

The covers are unrecognizable in the wrong faces (handoff method step 6), so four OFL display faces
are bundled as **static** TTFs:

- `SpaceMono-Regular/Bold` (Google Fonts static)
- `ArchivoBlack-Regular` (Google Fonts static)
- `ArchivoNarrow-Regular/Bold` — **instantiated from the variable font** with `fonttools`
- `LibreBaskerville-Regular/Bold/Italic` — **instantiated from the variable font** with `fonttools`

Files live in **`client/assets/fonts/`** (RN source) and are duplicated in
**`client/android/app/src/main/assets/fonts/`** (what the Metro-less debug build packages).
`client/react-native.config.js` now has `assets: ['./assets/fonts']` (run `npx react-native-asset`
to re-sync the android copy after adding faces).

### ⚠️ Font-family GOTCHA (read before touching `tokens.ts`)
RN Android resolves an `assets/fonts` face by **filename**: `fonts/<fontFamily><_bold?><_italic?>.ttf`.
It does **not** use the font's internal family name. So each face is referenced by its **exact file
base name** and the text **must not** also set `fontWeight`/`fontStyle` (that makes RN look for a
non-existent `_bold`/`_italic` file and silently fall back to system sans):

```
FONT.mono            = 'SpaceMono-Regular'
FONT.monoBold        = 'SpaceMono-Bold'
FONT.archivoBlack    = 'ArchivoBlack-Regular'
FONT.archivoNarrow   = 'ArchivoNarrow-Regular'
FONT.archivoNarrowBold = 'ArchivoNarrow-Bold'
FONT.baskerville     = 'LibreBaskerville-Regular'
FONT.baskervilleBold = 'LibreBaskerville-Bold'
FONT.baskervilleItalic = 'LibreBaskerville-Italic'
FONT.serif           = 'serif'   // Android has no Georgia; generic 'serif' = a real serif face
```

If a cover renders in plain system sans, this is the first thing to check.

---

## 3. Verification done

- **7-agent adversarial fidelity audit** (one per surface) comparing each ported file against the
  prototype source → 31 findings; **seal + placement came back clean**. All actionable findings
  fixed (3 MAJOR: Static-Fuzz stacked/pink title, `.sh-org` font, Archive filed-date year; plus the
  minors). The only skipped items are RN platform limits and two low-value structural nits (see §4).
- Gate: **`tsc` 0 errors · lint 0 errors in the changed files · jest 61/61** across
  `src/newsstand` + `AppShell.test` + `MainScreen*`.
- **APK built + installed**: `assembleDebug -PreactNativeArchitectures=arm64-v8a` →
  `app-arm64-v8a-debug.apk` (86 MB). Confirmed at the binary level that all 8 fonts and
  `index.android.bundle` are packaged. Installed and launched on device `R5CW41A60JP`.

---

## 4. Known gaps / deferred (pick up here)

**Visual (fidelity nits deliberately not done):**
- **Cover title `<br>` breaks not honored** for `plain-letter` (Quiet Post) — the fixture carries a
  plain `title`; the prototype's `titleHtml` forces specific line breaks. Static Fuzz is handled by
  word-stacking, but a general fix = add `titleLines?: string[]` (+ accent index) to `CoverParams`
  and populate the fixtures. Would also let Nightjar/Cold Harbor set exact breaks.
- **Archive Letters filter row scrolls with content** — the prototype pins `.ar-filters` above the
  scroll; ours is inside the shared tab `ScrollView`. Minor; needs the filter row lifted out.
- **Details-sheet drag reveal** — the prototype's sheet rises with the swipe-up finger
  (`sheetProgress`); we use an always-mounted RN `<Modal>` (audit M5 reliability) that slides in on
  release. Intentional trade-off; revisit only if the drag feel matters.
- **RN can't `backdrop-filter`** — the stand hint pills / hold-ring use a bumped bg opacity instead
  of frosted glass. Would need a `BlurView` native lib.
- **`· obfs4` relay tag is synthesized** — appended in the details sheet when transport is onion.
  The real relay descriptor string isn't in the `Publication` model; wire it through if/when the
  transport layer lands.

**Functional / process (from the earlier handoff, still open):**
- **On-device VISUAL verification is the real acceptance test** and has not been done by me
  (physical-phone constraint). Eyeball the covers (esp. the LIGHT ones and the bundled faces), the
  header seal placement, and the inline doormat.
- **MANDATORY on-device egress test** (from the security work): open the "STIQ Diagnostics → Egress
  Canary" letter in the viewer and confirm it reads **SILO HOLDS**.
- **Transport & issuing remain OUT OF SCOPE** on device (fixtures + `FixtureIssueSource` only). The
  real Tor `IssueSource`, issuing/packing/signing/hosting are the deferred off-device build.
- Not yet: OS push notifications (in-app banner ships instead), F-Droid/release build, merge.

---

## 5. Build & install

```sh
cd client && npm run verify-deps          # @noble/hashes guard — must pass
cd client/android
export JAVA_HOME="/c/Program Files/Android/Android Studio/jbr"   # git-bash
./gradlew assembleDebug -PreactNativeArchitectures=arm64-v8a     # arm64 only (fast)
adb install -r -d app/build/outputs/apk/debug/app-arm64-v8a-debug.apk
```

`npm run typecheck && npm test && npm run lint` before any commit. Worktrees have no
`client/node_modules` — it's junctioned to the main checkout; never run `npm install` inside a
worktree (see `client/CLAUDE.md`).

---

## 6. Changed files

**New:** `client/src/newsstand/ui/Seal.tsx`, `client/assets/fonts/*.ttf` (8),
`client/android/app/src/main/assets/fonts/*.ttf` (8).
**Rewritten:** `Cover.tsx`, `NewsstandHome.tsx`, `Doormat.tsx`, `Stand.tsx`, `Archive.tsx`.
**Edited:** `DetailsSheet.tsx`, `NewsstandScreen.tsx`, `tokens.ts`,
`app/AppShell.tsx` (overlay removed → props to MainScreen), `app/screens/MainScreen.tsx` (Seal in
header, Doormat in feed chrome, entry props), `react-native.config.js` (fonts asset).

**One-line lesson (still):** when a design handoff ships a working prototype, the prototype IS the
spec — open it, run it, port it token-for-token.
