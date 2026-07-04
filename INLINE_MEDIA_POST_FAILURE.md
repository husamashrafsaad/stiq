# Inline‑media post failure — investigation record

**Status (updated 2026‑07‑05, second pass):** ROOT CAUSE ISOLATED BY ELIMINATION **+ FIXED** (in code;
needs one on‑device smoke test to confirm). The relay and the client's `AppRuntime.post()` path are
BOTH proven innocent for realistic media sizes (reproductions below). The failure is confined to the
**RichEditor WebView bridge** — the large base64 media token does not survive the round‑trip between
the sandboxed WebView editor and React Native, so by the time `post()` runs the body is empty/truncated
(empty ⇒ `doPublish` early‑returns ⇒ "nothing posts / no optimistic render"; truncated ⇒ a corrupt
token posts). Fix implemented (§0.5): a `MediaRefs` placeholder shim keeps all base64 off the bridge,
applied to both RichEditor‑backed composers (feed `ComposerScreen` + shared `FullMessageEditor`).

The original "facts only" record is preserved below §0.

---

## 0. Second‑pass findings (2026‑07‑05) — what is now PROVEN

### 0.1 The relay is NOT the cause (executable proof)
A reproduction of the **deployed** relay config (`max_event_bytes = 524288`, khatru WS
`MaxMessageSize` left at its 512000 default) shows it **accepts** blind notes carrying:
- a max picture (~64 KB base64) — `ok-true`
- a ~30 s audio clip (~180 KB) — `ok-true`
- a MAX voice payload (~267 KB base64) — `ok-true`
- ~400 KB of content — `ok-true`

The only size ceiling that bites is the WS frame limit **512000**: an event whose *on‑wire frame*
exceeds it is dropped with `close 1009 (message too big)` and **no OK frame** (khatru logs nothing —
`relay.Log = io.Discard`), which is exactly the "silent, unlogged" failure this doc chased. But that
wall sits at ~510 KB of content — **far above** any single inline‑media note the client can build
(picture cap 64 KB; voice cap 200 KB decoded ≈ 267 KB base64). So it cannot explain the failure.
Tests: `relay/internal/relayapp/mediasize_probe_test.go`
(`TestDeployedRelayAcceptsRealisticMediaNotes`, `TestRelayWSFrameLimitIsFarAboveMedia`).

Corollary: the note kind matters. A *standalone voice post* (kind 1222) duplicates the base64 into
BOTH `content` AND an `imeta` tag → a max clip is ~546 KB on the wire → over 512000 → silently
dropped. A *note with an inline `[[voice:…]]` token* (the "tweet with audio" path) carries ONE copy
(~273 KB) → accepted. So if standalone voice ever fails while inline voice succeeds, this is why.

### 0.2 `AppRuntime.post()` is NOT the cause (executable proof)
Driving the REAL post path — `withMyName` → `publishPost` → `feedSigner.sign` (BlindSigner, community
key loaded) → `publishOptimistic` → `deliver` — with the exact content the composer hands over (a body
carrying an inline `[[pic:…]]` / `[[voice:…]]` base64 token, up to ~270 KB) shows every case:
posts **blind**, renders **optimistically**, delivers **accepted**, and is **not** auto‑hidden.
Test: `client/src/app/inlineMediaPost.repro.test.ts` (3/3 pass). Also confirms the blind signer,
`tokenCost` (=1, weight‑pricing dark), base64 (chunked), attribution, and auto‑moderation
(`bodyForMeasure` strips media before length measurement) are all size‑safe.

### 0.3 Native transport is NOT the client‑side wall
`StiqSocketModule.send` (hand‑rolled WS over Tor SOCKS) writes frames of any size — it emits the
64‑bit extended length header for payloads ≥ 65536 and has no outgoing size cap. So a ~273 KB EVENT
frame is sent fine, and §0.1 shows the relay accepts it.

### 0.4 => The RichEditor WebView bridge is the remaining suspect (by elimination)
The ONLY layer between the user's composed media and `post()` that the reproductions above do NOT
exercise is the sandboxed contenteditable editor (`client/src/feed/components/RichEditor.tsx` +
`richEditorHtml.ts`). The full base64 token crosses the react‑native‑webview bridge **twice**:
- **RN → WebView (insert):** `webRef.postMessage(JSON.stringify({type:'insertToken', token}))`.
  On Android this is delivered by embedding the payload into an `evaluateJavascript` script — and it
  is **JSON‑encoded twice** (`RNCWebViewManagerImpl.kt`: `eventInitDict.put("data", args…)` then
  `eventInitDict.toString()`), so a 270 KB token becomes a ~540 KB script string.
- **WebView → RN (change / flush):** `window.ReactNativeWebView.postMessage(JSON.stringify({type:'change'|'flushed', md}))`
  marshals the whole body back through the `@JavascriptInterface postMessage(String)` on every edit
  and at publish.

Corroborating evidence that the team already hit large‑payload trouble on this exact bridge: the page's
paste path hard‑caps at 100 KB (`richEditorHtml.ts` `insertText`: `if (raw.length > 100000) raw = raw.slice(0, 100000)`)
— but `insertToken` has **no such cap**. If either bridge hop drops/truncates the payload, RN's
`content` state loses the token; at Publish `handlePublish` → `requestMarkdown` → `flushNow` posts the
(also‑large) body back, and if that hop fails too the 250 ms/500 ms fallback publishes RN's stale
`content` (empty for a media‑only note) → `doPublish('')` early‑returns on
`!body.trim() && !title.trim()` → **nothing posts, no optimistic render**. Exactly the reported symptom.

### 0.5 Fix (IMPLEMENTED — needs one on‑device smoke test)
Keep the large base64 OUT of the WebView bridge. New helper `client/src/feed/mediaRefs.ts` (`class
MediaRefs`) swaps a media token's base64 tail for a short opaque ref (`…;STIQMEDIAREF<hex>]]`); only the
compact PLACEHOLDER crosses the bridge, and the full token is held RN‑side keyed by ref and reassembled
at the publish/draft‑save boundary. The placeholder keeps the token's metadata prefix (so the chip
still renders) and uses only `[A‑Za‑z0‑9]` (so it still matches every downstream token regex — chip
anchor, `bodyForMeasure` strip, `extractInline*`). The published event / saved draft is byte‑identical
to today.

Applied to BOTH RichEditor‑backed composers (the small `setDraft`‑state composers for DMs/channels/
groups/comments never used the bridge and were already fine):
- `ComposerScreen.tsx` (the feed "tweet‑like post" — the reported failure): content holds placeholders;
  insert → `toPlaceholder`; open/draft‑resume → `ingest` (full→placeholder); publish + draft‑save →
  `reassemble` (placeholder→full); picture‑allowance measured on the reassembled body.
- `FullMessageEditor.tsx` (shared "Expand to editor" for comments/channels/DMs/groups): `editorValue =
  ingest(value)` in, `onChangeDraft(reassemble(md))` + `onSubmit(reassemble(text))` out, inserts via
  `toPlaceholder`.

An adversarial multi‑agent review of the first cut found two real defects, both FIXED:
1. **Dangling‑placeholder / zombie draft (HIGH):** the editor's `flushed` handler calls `onChange`
   BEFORE the publish callback, re‑arming the debounced autosave; `doPublish` then deleted the draft
   but the re‑armed timer survived, and if the composer reopened within ~800 ms (map swapped to a fresh
   empty `MediaRefs`) the stale save reassembled the old placeholder against the empty map and persisted
   a dangling `STIQMEDIAREF` → permanent media loss. Fixed by clearing the autosave timer in
   `doPublish`, in the open effect, and in `resetToFresh` (all before swapping the map), plus a
   defensive `MediaRefs.hasUnresolvedRef` guard in `scheduleSave` that refuses to persist a body with an
   unresolved ref.
2. **FullMessageEditor unfixed (HIGH):** the shared Expand‑to‑editor surface still routed full base64
   through the same bridge — same root cause. Fixed as above.

Tests: `client/src/feed/mediaRefs.test.ts` (round‑trips, idempotency, downstream‑regex compat, the
dangling guard), `client/src/feed/components/ComposerScreen.media.test.tsx` (insert→placeholder,
publish→full, media‑only note not empty, no zombie draft after publish), and
`client/src/feed/components/FullMessageEditor.media.test.tsx`. Full jest suite green (148 suites /
1204 tests); typecheck + lint clean. STILL NEEDS one device build to confirm the real WebView bridge is
happy end‑to‑end (record audio → publish; add picture → publish).

---

## 1. Symptom (as reported by the user, not reproduced under instrumentation)

- Posting a note with an inline photo or audio: (A) does not render optimistically, and (B) either
  never posts, or shows the per‑item "failed / Retry / Cancel" state.
- Text‑only notes post normally.
- After the relay change in §5 was applied, the user re‑tested and reported it **still fails**.

These are user observations. No `adb logcat` trace or relay‑side receipt of a failing media post was
captured this session, so the point of failure is not directly established.

---

## 2. Facts — client code (read directly from the repo)

- Inline media is carried as base64 **inside `event.content`**, not as a separate event or attachment:
  - voice token `[[voice:<mime>;<dur>;wf=…;<base64>]]` — `client/src/feed/voice.ts`
  - picture token `[[pic:<res>;<colours>;l=…;<base64>]]` — `client/src/feed/picture.ts`
- Hard size caps on the decoded payload:
  - `MAX_VOICE_BYTES = 200 * 1024` = 204800 bytes (`voice.ts`)
  - `MAX_PICTURE_BYTES = 64 * 1024` = 65536 bytes (`picture.ts`); a comment there notes the largest
    *framed* picture is ~48.5 KB decoded.
- base64 expansion of the max voice payload: 204800 decoded → **273068** base64 characters (~267 KB).
  Max framed picture ~48.5 KB decoded → ~64 KB base64 (hard token cap 64 KB decoded → ~85 KB base64).
- A "tweet with audio" composed in the note editor inserts an inline `[[voice:…]]` token into the note
  body via `ComposerScreen` → `VoiceComposer.onSend` → `edRef.insertToken(...)`, and is published as a
  **kind‑1 note** — i.e. the *same event kind* as a text note. (`client/src/feed/components/ComposerScreen.tsx`)
- The publish path is `AppRuntime.post()` → `publishPost()` → `feedSigner.sign()` → `publishOptimistic(event)`:
  - `publishOptimistic()` calls `store.save(event)` (the optimistic render) **before** `deliver()`.
  - `deliver()` marks the event `failed` on relay rejection, publish timeout, **or a thrown exception**.
  - `buildPost()` performs **no size validation** (it only throws on empty content).
  - (`client/src/app/AppRuntime.ts`, `client/src/feed/compose.ts`)
- Blind signing (`client/src/blind/blindSigner.ts`): a blind post spends `tokenCost(content, tags, bytesPerToken)`
  wallet tokens and throws `BlindTokensExhausted` if the wallet is short.
- Token cost (`client/src/blind/tokenCost.ts`): `_bytesPerToken` defaults to `0`; when it is `0`,
  `tokenCost()` returns exactly `1`. `setBytesPerToken()` has **no production caller** (grep: it is only
  referenced in `*.test.ts`). Therefore in production **every note costs exactly 1 token regardless of
  size** — a media note and a text note both cost 1 token.

## 3. Facts — relay code (read directly from the repo)

- Default content cap: `DefaultMaxEventBytes = 64 * 1024` (`relay/internal/config/config.go`).
- `MaxEventBytes` is applied as khatru's `MaxContentLength` at startup (`relay/internal/relayapp/relay.go:79`)
  and advertised as NIP‑11 `max_content_length`.
- Relay weight‑pricing: `BytesPerToken` defaults to `0`; `TokenCost()` returns `1` when it is `0`
  (`relay/internal/policy/weight.go`). So the relay requires exactly 1 token per event by default.
- WebSocket frame limit: khatru `v0.19.1` sets the WS read limit from `MaxMessageSize`, whose default is
  **512000 bytes** (`handlers.go:110` applies `conn.SetReadLimit(MaxMessageSize)`; `relay.go:45` default).
  The STIQ relay does **not** override it (no `SetReadLimit`/`MaxMessageSize` in `relay/`). This is a
  separate limit from `max_content_length`.

## 4. Facts — deployed relay (`root@43.98.175.213`, read over SSH)

- Config file: `/etc/stiq-relay/config.json`. Service: `stiq-relay.service`, listens `127.0.0.1:3334`, Tor‑fronted.
- Before the change: the config set **neither** `max_event_bytes` nor `bytes_per_token` → code defaults
  applied (64 KB, 0). NIP‑11 advertised `max_content_length: 65536`.
- Deployed `allowed_kinds` includes `1, 7, 1111, 1222, 1244, 30023` (notes, reactions, comments, voice
  message, voice comment, article) — the kinds media rides on are permitted.
- `bytes_per_token`: unset (→ 0). `blind_required`: unset (→ false).
- **The relay journal logs no per‑event rejection/error/limit lines.** `journalctl -u stiq-relay` since the
  restart shows only systemd start/stop entries. There is therefore **no relay‑side evidence** of whether
  the failing media posts arrived at the relay or what response they got.

## 5. Change that was applied — and its result

- Applied 2026‑07‑05 03:06 UTC: set `"max_event_bytes": 524288` (512 KB) in `/etc/stiq-relay/config.json`,
  backed up the previous file to `config.json.bak-20260705-030629`, restarted `stiq-relay` (came back
  active). Live NIP‑11 now reports `max_content_length: 524288`.
- Also persisted in `deploy/stiq-up.sh` (which regenerates `config.json` on every run) so a redeploy keeps
  it. Committed on `master` as `7891da2`.
- **Result: the user re‑tested and media‑note posting still fails.** Conclusion supported by this fact: the
  64 KB `max_content_length` cap was **not** the (sole) cause. Everything else in this file is unchanged by
  the fix.

## 6. Not established (open questions — explicitly NOT facts)

- **Where** the failure occurs: client throws before send (no optimistic render) vs relay rejects
  (unlogged) vs Tor/WebSocket transport failure on a large frame. Not determined.
- The **actual serialized size** of a photo note vs an audio note on the wire, and whether it exceeds
  khatru's 512000‑byte WS `MaxMessageSize`. Not measured on device. (Arithmetic estimate for max audio:
  273068 base64 + JSON/tags overhead; not confirmed against the real event.)
- Whether inline media posts succeed on **other surfaces** (channels / DMs / comments). Not tested this session.
- Whether **photo** and **audio** fail for the same reason (photo events are much smaller than audio).
- Whether the failing case is a kind‑1 note with an inline token, or a standalone voice post (kind 1222).

## 7. How to diagnose next (concrete steps; not conclusions)

1. On device: `adb logcat` while posting (a) a photo note and (b) an audio note. Establish whether the
   optimistic copy renders (i.e. `store.save`/`publishOptimistic` ran) or an exception preceded it, and
   capture any `[STIQDBG]`/error output.
2. Instrument `AppRuntime.deliver()` to log, per media post: `event.id`, `JSON.stringify(event).length`,
   the publish result (`accepted` / `offline` / rejected), and any thrown error.
3. Compare that measured length to `512000` (WS `MaxMessageSize`) and `524288` (`max_content_length`).
4. On the relay: raise log verbosity or add a temporary reject‑log, or `tcpdump` the loopback WS, to
   confirm whether the media EVENT frame arrives and what OK/NOTICE the relay returns.
5. If the WS `MaxMessageSize` (500 KB) turns out to be the wall, it requires a **relay binary change**
   (set `relay.MaxMessageSize`) + rebuild + redeploy — the config file cannot raise it.

## 8. File/line references

- `client/src/feed/voice.ts` — `MAX_VOICE_BYTES`, `encodeInlineVoice`
- `client/src/feed/picture.ts` — `MAX_PICTURE_BYTES`, `encodeInlinePicture`
- `client/src/blind/blindSigner.ts`, `client/src/blind/tokenCost.ts`
- `client/src/app/AppRuntime.ts` — `post()`, `publishOptimistic()`, `deliver()`
- `client/src/feed/compose.ts` — `buildPost()`, `publishPost()`
- `relay/internal/config/config.go` — `DefaultMaxEventBytes`, `MaxEventBytes`, `BytesPerToken`
- `relay/internal/relayapp/relay.go` — `lim.MaxContentLength = cfg.MaxEventBytes`
- `relay/internal/policy/weight.go` — `TokenCost`, `chargeableSize`
- khatru `v0.19.1` — `handlers.go:110` (`SetReadLimit`), `relay.go:45` (`MaxMessageSize: 512000`)
- `deploy/stiq-up.sh` — generated relay `config.json` (now sets `max_event_bytes`)
- Server: `/etc/stiq-relay/config.json` (+ backup `config.json.bak-20260705-030629`)
