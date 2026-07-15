# STIQ 9-bug round — coordination (2026-07-15)

**Worktree:** `D:\stiq\.claude\worktrees\stiq-9bug-round` (branch `claude/stiq-9bug-round`, off master @768b123)
**node_modules:** junctioned from the main checkout. **NEVER run npm install/ci/dedupe here** — it would
corrupt the shared tree (see client/CLAUDE.md, the @noble/hashes trap). `npm run typecheck|test|lint` are fine.

## Rules for every agent

1. **Stay inside your file lane** (below). Two agents run at once; touching a file outside your lane
   will collide with a peer. If you believe you MUST edit a file outside your lane, STOP and ask the lead.
2. **Ship-dark flags go in `client/src/config.ts`**, following the house pattern exactly:
   `export const FLAG_NAME = true as boolean;` with a doc comment stating what OFF means
   ("byte-identical to today"). `as boolean` (not `as const`) is deliberate — it defeats literal-type
   narrowing so BOTH branches typecheck. See `NATIVE_SCHNORR_VERIFY` (config.ts:96-111).
3. **Hiding a feature = ship-dark, never deletion.** Follow the `apkUpdatesEnabled` precedent
   (`SettingsScreen.tsx:120-125` + `SettingsScreen.updates.test.tsx`): gate the flag in config.ts, thread
   it down as an optional prop, and **conditionally render**. Do not delete or comment out JSX or logic.
   A test must pin "section ABSENT when flag off, PRESENT when on".
4. **Green before you report:** `cd client && npm run typecheck && npm test && npm run lint`. Baseline is
   jest **2497 passing**. Report your new total.
5. **Never `new URL()` at runtime** (breaks on Hermes — use `client/src/util/url.ts`).
6. Report back: what you changed, why, files touched, test count, and anything you had to decide.

## Shared diagnosis (verified by the lead — trust this, don't re-derive)

- **Pictures are base64-INLINE inside the post body**, up to 48KB each (`pictureRules.ts:40`,
  `MAX_PICTURE_BYTES = 64KB` in `picture.ts:31`). They arrive with the feed REQ over Tor whether or not
  the viewer taps. This is the root of the "app is unusable" complaint.
- **The "Fetching over Tor…" spinner is fake**: `PictureChip.tsx:109-117` is a hardcoded
  `780 + Math.random()*480` ms delay. No fetch happens. `decodePicture` is local+synchronous.
- **`ComposerScreen.doPublish` awaits `onSubmit`** (line 494-502) and holds a `publishPhase='posting'`
  overlay for the whole blind draw (PoW mining + Tor round-trips), up to `PUBLISH_CEILING_MS = 20_000`.
  Meanwhile `AppRuntime.post`'s own comment (line 7167-7168) claims *"onSubmit calls post()
  fire-and-forget, so the foreground await never blocks the UI"* — **that comment is false**. This
  contradiction is the "clicking publish lags" bug.
- **`pendingPicBytes` (ComposerScreen.tsx:337-339)** runs `mediaRefs.current.reassemble(content)` —
  rebuilding the full ≤48KB base64 — on **every keystroke**. This is the "laggy inside the posting box" bug.
- **`AppShell.tsx` renderScreen() is a `switch`** that fully unmounts `MainScreen` when the screen becomes
  `'lock'`. Composer state is local `useState` → destroyed. Unlock mounts a fresh MainScreen → feed.
- **`App.tsx:1301`** calls `runtimeRef.current?.lock()` on AppState `'background'` — the OS image picker
  backgrounds the app, so picking a photo instantly locks it mid-picker.
- **Channels (NIP-53 kinds 1311/30311) are inside `FEED_KINDS`** → pulled unscoped for every channel in
  the community regardless of membership. NIP-29 groups are already correctly scoped
  (`AppRuntime.openGroup/closeGroup` + `App.tsx:1443-1465`) — **copy that pattern**.
- **`HANDLE_SUGGESTIONS` is 10 hardcoded strings** (`OnboardingScreen.tsx:65-68`) and
  `PRESET_GRADIENTS` is 8 hardcoded specs (line 53-62). That is the "not actually random" complaint.
- **Voice is structurally IDENTICAL to pictures, and heavier.** `feed/voice.ts` — inline base64 in the body
  as `[[voice:<mime>;<dur>;wf=<csv>;<base64>]]`, mirroring `[[pic:...]]`. `MAX_VOICE_BYTES = 200KB`
  *decoded* (≈267KB base64) vs a picture's 48KB. Kinds 1222 (standalone voice post) / 1244 (voice comment)
  are **in `FEED_KINDS`** → on the firehose. Two forms exist: a standalone post whose whole `content` is a
  `data:` URI, AND an inline token inside a normal body.
- **The pic/voice split is only at the LEAF component.** `feed/inlineMedia.ts` (`BodySegment` union,
  `segmentInlineMedia`, `bodyForMeasure`, `countInlineMedia`) and `feed/mediaRefs.ts` (`TOKEN_RE` matches
  both grammars) **already** treat pic+voice as one token family, symmetrically. But `extractInlineVoices`
  eagerly parses the FULL base64 into a ready `VoiceMessage` at segment time, and `VoicePlayer.tsx` mounts
  its whole waveform UI on render — whereas `extractInlinePictures` yields a lazy reference and
  `PictureChip` defers decode to a tap. `RichText.tsx:267-270` documents this asymmetry in its own comment
  ("lazy chips" vs "player blocks"). Make the segment model laziness-symmetric.
- **`PostCard.tsx:155` bypasses `RichText`** for standalone voice posts and mounts `VoicePlayer` directly.
  "Everywhere" includes this path. Every other surface (comments, DMs, channels, groups) goes through
  `RichText.tsx` → `segmentInlineMedia`, so fixing that one function covers them all.
- **A real, complete lazy-fetch-over-Tor pipeline already exists and is UNWIRED**: `media/mediaService.ts`,
  `media/upload.ts` (Blossom), `nostr/imeta.ts`, `feed/components/ImagePlaceholderCard.tsx` — blurhash
  placeholder → tap → `torFetch` → sha256-verify → `renderedMediaCache`. It fetches from a **Blossom HTTP
  host**, NOT the relay, so it is NOT a drop-in (STIQ deliberately has no media host — see `upload.ts:1-9`).
  But `renderedMediaCache`, the Tier-0/1/2 state shape, and the tap-to-load ergonomics are worth reusing.

## User decisions (already made — do not relitigate)

- **Pictures → separate typed `KIND_PICTURE = 30351` event**, fetched on tap. User accepted that the relay
  learns which posts carry pictures. Build the fetch as a **fetch-by-ID*S*** helper (array param) so a
  decoy cover set can be layered on later without rework.
- **VOICE gets the SAME treatment as pictures** (user, 2026-07-15): *"I need voice messages everywhere to
  load lazy like pictures, so when the play button is clicked, it's a loading screen fetching from tor, and
  the backend mechanism is the same as that with pictures."* → **ONE shared blob mechanism serves both
  modalities.** Do NOT build a second parallel system for voice (this repo has a recorded history of the
  same element being re-implemented divergently across worktrees — see the `parallel-dev divergent
  elements` memory). Slot C builds the mechanism; Slot I moves voice onto it.
- **Channel sync → scope to joined + decoy cover set**, reusing `buildCoverSet`/`MIN_DECOY_POOL`/frozen-pool
  from `subscriptionPlan.ts`. Fall back to the firehose below the decoy-pool floor.
- **PIN → lock on cold start only.** No idle timer, no lock-on-background.

## File lanes

| Slot | Bug | Owns (exclusive) |
|---|---|---|
| A | 1 — composer lag | `feed/components/ComposerScreen.tsx`, `feed/mediaRefs.ts`, `AppRuntime.ts` (`post`/`signPendingWrite` only), `App.tsx` (the post-failure Alert only) |
| B | 9 — random gradient/name | `app/screens/OnboardingScreen.tsx`, `media/gradient.ts`, `profile/displayName.ts`, new wordlist file |
| C | 2 — **shared lazy blob mechanism** + pictures onto it | `feed/mediaBlob.ts` (new), blob fetch service (new), `feed/picture.ts`, `feed/inlineMedia.ts`, `contracts/index.ts`, `feed/components/PictureComposer.tsx`, `nostr/RelayClient.ts` (fetch-by-ids only) |
| I | voice → onto C's mechanism + lazy gate | `feed/voice.ts`, `feed/components/VoicePlayer.tsx`, `feed/components/VoiceComposer.tsx`, `feed/components/PostCard.tsx` (standalone-voice path), `media/voiceRecorder.ts` |
| D | 8 — sync scoping | `nostr/subscriptionPlan.ts`, `channels/channels.ts`, `channels/subscriptions.ts`, `App.tsx` (sub wiring) |
| E | 7 — author's note dark | `app/screens/MainScreen.tsx` (author's-note block only), `config.ts` (its own flag) |
| F | 3 — picture card transition | `feed/components/PictureChip.tsx` |
| G | 4 — PIN lock triggers | `App.tsx` (AppState/lock), `lock/autolock.ts`, `config.ts` (AUTO_LOCK_MS) |
| H | 5+6 — PIN UI dark | `app/screens/SettingsScreen.tsx`, `app/screens/OnboardingScreen.tsx` (PIN step), `app/route.ts`, `app/AppShell.tsx` |

Waves (2 agents max concurrent): **W1** A+B · **W2** C+E · **W3** D+F · **W4** I+G · **W5** H.

**Dependency order (why the waves are what they are):**
- **C is the keystone.** F (picture card transition) and I (voice) both build on C's mechanism — the
  "loading circle fetching from Tor" the user wants is only *truthful* once C makes the fetch real.
  Neither may start before C lands.
- C and D both touch the firehose kind set in `contracts/index.ts` — sequential waves, never concurrent.
- `config.ts` is touched by several slots — only ever **append your own flag**; never reformat the file.
- G and H both touch PIN surfaces + `config.ts`; H must follow G.
- B (OnboardingScreen) must land before H (which edits the onboarding PIN step).
