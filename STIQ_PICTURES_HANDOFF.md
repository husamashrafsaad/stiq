# Stiq Pictures — implementation handoff

A private, load-on-tap **picture modality**, built build-wide from `design_handoff_pictures`.
A photo never leaves the device; the composer attaches a tiny, deterministic **pixel-art** version
**inline** in the message body. Every surface (feed, comments, DM, channels) renders it as a quiet
chip that decodes on tap; a fullscreen viewer holds the only **Save PNG**. It's a composer option,
"just like adding an embed or a link" — **Add ≠ Post** (it drops a token into what you're writing).

## Architecture (zero new npm deps)

Pick photo (`react-native-image-picker`, already a dep) → **native RGBA decode** (extended
`StiqImageModule.kt` — center-crop-cover to a square + area-scale) → **pure-JS median-cut + dither**
(`feed/pixelEngine.ts`, a faithful port of the design engine) → **compact packed token**
(`feed/picture.ts`: 7-byte header + palette + bpi-packed indices, base64; matches `weight()`) →
inserted inline like inline-voice → rendered by decoding the token → **pure-JS stored-DEFLATE PNG**
(`media/png.ts`, no pako) → `<Image source={{uri:'data:image/png…'}}>`. Rendering is **lazy**:
`extractInlinePictures` is cheap (regex only); the base64→unpack→PNG-encode runs only on tap.

### Key files (new)
- `feed/picture.ts` — inline token codec (encode/extract/strip/has/summary + pack/unpack/decode). Mirrors `feed/voice.ts`.
- `feed/pixelEngine.ts` — `pixelate` (transformDownsample + medianCut + 5 dithers), `weight()`.
- `media/png.ts` — pure-JS PNG encoder (CRC32/Adler32/stored DEFLATE). Proven zlib-decodable (`png.decode.test.ts`).
- `feed/pictureRules.ts` — organizer limits doc (kind-30078 `d=stiq:picture-limits`).
- `media/pictureAllowance.ts` — per-period spend store (SecureStorage) + `picturesSpentThisPeriod()` sync accessor.
- `feed/inlineMedia.ts` — `bodyForMeasure` (strip media before length gates) + `inlineMediaSummary` (voice+picture-safe one-line preview).
- `feed/components/PictureChip.tsx` — quiet chip → tap-decode → fullscreen viewer + Save PNG.
- `feed/components/PictureComposer.tsx` — Choose→Frame→Add (pan/zoom/rotate live preview, res/colours/dither, label, allowance meter + gate).

### Wiring (edits)
- Native: `StiqImageModule.kt` +`pixels(base64,res)` (RGBA) +`savePng(base64,name)` (MediaStore). `mediaService.ts` bridges both.
- Render: `RichText.tsx` extracts+strips pictures and appends `<PictureChip>` — **every surface inherits it**. `richEditorHtml.ts` shows the token as an atomic chip.
- Compose: `ComposerScreen`, `ChannelEditorModal`, `ConversationView`, `ChannelView`, `GroupView`, `ChannelComposer` all get an "Add picture" option gated on `pictureRules.allow`.
- State: `AppRuntime` (snapshot `pictureRules`+`picturesSpentBytes`, `applyOrgConfig` PICTURE_RULES_D_TAG, `loadActiveCommunityPolicy`, `accountPictures` in every compose path) → `App.tsx` → `AppShell` → `MainScreen` → composers. `communityStore` persists `pictureRules`.
- Leak-fix: `draftStatus` (measure+snippet), summary call sites swapped to `inlineMediaSummary`.
- Dashboard: `issuer/organizer-server.mjs` `/api/picture-rules` route (signs `stiq:picture-limits`), `organizer.html` + `organizer-ui.js` "Pictures" tab.

## Organizer controls & enforcement (relay stays BLIND)
Organizer sets: allow on/off, per-period allowance (KB) + period (h), max bytes/picture, max res, max colours.
- **Client** enforces all of it — the composer's Add button disables when a picture exceeds the per-picture cap or the member's remaining period allowance (posts are relay-blind, so per-member spend can only be tracked client-side).
- **Relay** enforces ONLY its existing **content-neutral** `max_event_bytes` size cap. The dashboard raise-only aligns that cap to fit the picture policy. **No picture kind, no picture tag, no picture-token parsing was added to the relay** — it can't tell a picture from any other bytes, who posted it, or when it's viewed (rendering is fully local, no on-tap fetch).

## Verification
`npm run typecheck` ✅ · `npm run lint` (0 errors) ✅ · `npm test` 987 pass (the lone `App.test.tsx` flake is a pre-existing parallel-worker clipboard-mock race — passes in isolation). PNG proven decodable via Node zlib. **On-device E2E (APK build + real photo) still pending** — needs `assembleDebug` (native module changed).

## Gotchas
- The relay's default `max_event_bytes` is 64KB; keep `maxBytesPerPicture` ≤ that (default 48KB) or a picture trips the generic size gate. The dashboard bumps it raise-only.
- Native module changed → a JS-only push won't work; needs an APK rebuild (`assembleDebug`).
- `▦` is a system-font glyph (U+25A6), not a twemoji — render as `<Text>`, not the emoji `Icon`.
