# Inline‑media post failure — investigation record (facts only)

**Status:** UNRESOLVED. Posting a tweet‑like note (kind‑1, no title) that contains an inline
**photo or audio** fails. Raising the relay content cap did **not** fix it. Root cause **not
determined**. This file records only verified facts + clearly‑labelled open questions — no conclusions.

Date of investigation: 2026‑07‑05 (UTC). Branch: `claude/kind-yalow-9cf25a`.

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
