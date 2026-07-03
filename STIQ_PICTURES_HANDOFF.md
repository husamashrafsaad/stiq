# Stiq Pictures — handoff (authoritative current state)

Everything about the **Stiq Pictures** modality, so you can clear the chat and continue from here.

A private, **load-on-tap pixel-art picture** modality, build-wide. A photo never leaves the device;
the composer attaches a tiny, deterministic pixel-art version **inline** in the message body (like
inline voice). Every surface (feed, comments, DM, channels, groups) renders it as a **quiet chip**
that decodes on tap; a fullscreen viewer holds the only **Save PNG**. It's a composer option "just
like adding an embed or a link" — **Add ≠ Post** (it drops a token into what you're writing).

**Status:** fully implemented, merged to **master** (latest: commit `3dda475`), **dashboard deployed
to the server**, and APK reinstalled on the test phone (`R5CW41A60JP`). `tsc` 0, lint 0 errors, full
jest green. The only thing left is a final on-device eyeball of the new quality tuning (below).

### Quality tuning (2026-07-04, commit `3dda475`)
On-device the framed picture looked "pixelated before the crop/zoom" — quality fell off as you
zoomed in. The engine order was already crop→pixelate (`transformDownsample` frames first, `quantise`
pixelates second), so this was **source resolution + sampling**, not an order bug:
- The native decoder scaled the WHOLE photo to a **512px** longer side *before* the JS cropper, so
  zooming had no fine detail left to sample. Bumped `WORK` 512→**1024** in `PictureComposer.tsx` (a
  4:3 photo then keeps ~768 shorter-side source px, ≥1:1 even at max zoom 3× / res 256²). Native
  already clamps `maxSide` to 1..2048, so this is **JS-only** — no Kotlin change.
- `transformDownsample` averaged a fixed **2×2** footprint; a large downsample (512→48) leaves each
  output pixel covering ~10×10 source px, so 2×2 aliases. Added an **AUTO** mode: pass `supersample<=0`
  → `n = clamp(round(visSide/res), 1, 4)`. The settled preview and the final Add render pass `0`
  (auto); the live drag frame keeps `1` for responsiveness.

---

## Architecture (ZERO new npm deps)

Pick photo (`react-native-image-picker`, already a dep) → **native RGBA decode** (`StiqImageModule.kt`
returns the WHOLE photo, `width×height`, scaled down, **no crop**) → **pure-JS median-cut + dither**
(`feed/pixelEngine.ts`) → **compact packed token** (`feed/picture.ts`: 7-byte header + palette +
bpi-packed indices, base64; matches `weight()`) → inserted inline like inline-voice → rendered by
decoding the token → **pure-JS stored-DEFLATE PNG** (`media/png.ts`, no pako) →
`<Image source={{uri:'data:image/png…'}}>`. Rendering is **lazy**: `extractInlinePictures` is cheap
(regex only); the base64→unpack→PNG-encode runs only on tap.

### Cropper (rewritten — was the "buggy crop" complaint)
`transformDownsample(src, srcW, srcH, transform, res, ss)` is a **cover-with-pan cropper**
(Instagram-style): at zoom 1 the square viewport shows a centred square that COVERS (photo's shorter
side fills), and pan slides it along the overflowing long axis; zoom tightens. `clampPan` keeps the
viewport inside the photo. This is why the native decoder returns the **full photo** (not a
center-crop) — so a non-square photo can actually be repositioned.

### New files
- `client/src/feed/picture.ts` — inline token codec (encode/extract/strip/has/summary + pack/unpack/decode). Mirrors `feed/voice.ts`.
- `client/src/feed/pixelEngine.ts` — `transformDownsample` (cover-with-pan) + `pixelate`/`pixelateWithPalette` (drag fast path, reuses palette) + `quantise`/`quantiseWithPalette` + 5 dithers + `weight()`.
- `client/src/media/png.ts` — pure-JS PNG encoder (CRC32/Adler32/stored DEFLATE). Proven zlib-decodable (`png.decode.test.ts`).
- `client/src/feed/pictureRules.ts` — organizer limits doc (kind-30078 `d=stiq:picture-limits`): `{allow, allowanceBytes, periodHours, maxBytesPerPicture, maxRes, maxColours}`.
- `client/src/media/pictureAllowance.ts` — per-period spend store (SecureStorage) + `picturesSpentThisPeriod()` sync accessor.
- `client/src/feed/inlineMedia.ts` — `bodyForMeasure` (strip media before length gates), `inlineMediaSummary` (one-line preview), `labelInlineMedia` (in-place token→placeholder).
- `client/src/feed/components/PictureChip.tsx` — quiet chip → tap → expand-to-square + spinner → loaded → double-tap → fullscreen viewer + Save PNG.
- `client/src/feed/components/PictureComposer.tsx` — Choose→Frame→Add modal (pan/zoom/rotate live preview, res/colours/dither, label, conic allowance ring + gate, "Added" overlay).

### Wiring (edits)
- **Native:** `StiqImageModule.kt` +`pixels(base64, maxSide)` (returns full-photo RGBA `{width,height}`) +`savePng(base64, name)` (MediaStore). `media/mediaService.ts` bridges both (`RgbaImage`, `getPixels`, `savePng`).
- **Render:** `feed/components/RichText.tsx` extracts+strips pictures in its memoized `parseRichText` (returns `pics`) and appends `<PictureChip>` — **every surface that renders a body inherits it**. `richEditorHtml.ts` shows a `[[pic:…]]` token as an atomic chip.
- **Compose:** after master's **unified-composer** refactor, the "Add picture" option lives in the shared `feed/components/MessageComposer.tsx` (`▦` in the `＋` menu, prop `onAddPicture`) and `feed/components/FullMessageEditor.tsx` (insert button); `PictureComposer` is mounted in `ComposerScreen`, `FullMessageEditor`, `ConversationView`, `ChannelView`, `GroupView`.
- **State:** `app/AppRuntime.ts` (snapshot `pictureRules`+`picturesSpentBytes`; `applyOrgConfig` case for `PICTURE_RULES_D_TAG`; `loadActiveCommunityPolicy`; `accountPictures(body)` called in every compose path — post/comment/postToChannel/channel-comment/postToGroup/sendDM) → `App.tsx` → `app/AppShell.tsx` → `app/screens/MainScreen.tsx` → composers. `communities/communityStore.ts` persists `pictureRules` (+ `normalizePictureRules`).
- **Leak-fix:** `feed/editorRules.ts` `measureBody` strips media before counting (so a picture token doesn't blow a note's char limit); `DraftsScreen`, `BroadcastCard`, `dm/conversations.ts`, `ChannelView`/`GroupView`/`ConversationView` reply-quotes, `MainScreen` saved-picker + pinned-note history all route body previews through `inlineMediaSummary`/`labelInlineMedia`.

---

## Organizer controls & enforcement (relay stays BLIND — hard requirement)

Organizer sets, from the dashboard **Pictures** tab: allow on/off, per-period allowance (KB) +
period (hours), max bytes/picture, max resolution, max colours. Published as a kind-30078
`d=stiq:picture-limits` event; the client consumes it in `AppRuntime.applyOrgConfig`, persists it on
the community, threads it to every composer, and enforces:

- **Client enforces everything** — the composer's Add button disables when a picture exceeds the
  per-picture cap or the member's remaining per-period allowance. Posts are relay-blind (throwaway
  per-post signatures), so per-member cumulative bytes can only be tracked client-side.
- **Relay learns NOTHING picture-specific** — no picture kind, no picture tag, no token parsing. It
  only enforces its existing **content-neutral** `max_event_bytes` size cap (the dashboard raises it
  raise-only to fit the picture policy). The relay can't tell a picture from any other bytes, who
  posted it, or when it's viewed (rendering is fully local — no separate event, no on-tap fetch).

### Dashboard (issuer/)
- `issuer/organizer.html` — the **Pictures** tab + inputs (`#pic-allow`, `#pic-allowance-kb`, `#pic-period-hours`, `#pic-maxbytes-kb`, `#pic-maxres`, `#pic-maxcolours`).
- `issuer/organizer-ui.js` — `loadPictureRules()` / `publishPictureRules()`.
- `issuer/organizer-server.mjs` — `GET/POST /api/picture-rules` (sanitize → save `picture_rules.json` → `signConfig('stiq:picture-limits', …)` → publish; raise-only bumps relay `max_event_bytes`).

**This is all committed to master (commit `8085a35`) and verified working** — running
`node issuer/organizer-server.mjs 7788` locally serves the Pictures tab and `/api/picture-rules`
returns the config.

---

## Verification
- `npm run typecheck` ✅ 0 · `npm run lint` ✅ 0 errors · `npm test` ✅ **1141 pass**.
- PNG proven decodable via Node zlib (`png.decode.test.ts`). Engine tests cover pan-reveals-at-base-zoom, square-clamps, 180° rotation, palette-reuse parity, weight()/token-size parity.
- **APK built (`assembleDebug`) + installed** on `R5CW41A60JP`.

## Gotchas
- **Native module changed** → a JS-only push won't work; needs an APK rebuild (`assembleDebug`, JDK 17 at `C:\Program Files\Android\Android Studio\jbr`). Run `npm run verify-deps` first.
- The relay's default `max_event_bytes` is 64KB; keep `maxBytesPerPicture` ≤ that (default 48KB) or a picture trips the generic size gate. The dashboard bumps it raise-only.
- `▦` is a system-font glyph (U+25A6), not a twemoji — render as `<Text>`, not the emoji `Icon`.
- Merge history: this landed across master's parallel **unified-composer** (`MessageComposer`/`FullMessageEditor`) and **post-editor-rework** (`editorRules.ts`, `draftStatus.ts` deleted) refactors; the leak-fix was re-applied afterward.

---

## What remains / next steps

1. ~~**Deploy the updated dashboard**~~ — **DONE (2026-07-04).** The dashboard runs as the
   `stiq-organizer` systemd service (`root@43.98.175.213`, key `~/.ssh/id_stiq`). **Real path is
   `/opt/stiq-organizer/issuer/`** (the old handoff said `/opt/stiq/organizer/` — wrong), it runs as
   user `stiq`, binds `127.0.0.1:7799`, and gates on **`STIQ_ORG_PASSWORD`** from
   `dashboard_auth/env` (not `ORG_PASSWORD`). The 3 files were scp'd (a `.bak-<ts>` was taken first),
   `chown stiq:stiq`, then `systemctl restart stiq-organizer`. **Verified end-to-end:** `POST
   /api/login` → 200, `GET /api/picture-rules` → `{allow:true, allowanceBytes:131072, periodHours:24,
   maxBytesPerPicture:49152, maxRes:256, maxColours:64}`, authed `GET /` now carries the Pictures tab.
   `serveFile` reads `organizer.html` fresh from disk each request, so the login-gated dashboard
   serves the new file. Redeploy recipe:
   ```sh
   scp -i ~/.ssh/id_stiq issuer/organizer.html issuer/organizer-ui.js issuer/organizer-server.mjs \
       root@43.98.175.213:/opt/stiq-organizer/issuer/
   ssh -i ~/.ssh/id_stiq root@43.98.175.213 \
       'cd /opt/stiq-organizer/issuer && chown stiq:stiq organizer.* && systemctl restart stiq-organizer'
   ```

2. **On-device E2E of the quality tuning** — the fixed APK is installed on `R5CW41A60JP`. Pick a real
   photo → zoom in and confirm the framed picture now holds detail (no "pixelated before the crop")
   → adjust size & quality → Add → verify the chip loads on tap across feed/DM/channel and Save PNG
   works.
