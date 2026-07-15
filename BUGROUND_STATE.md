# STIQ 9-bug round — STATE / HANDOFF (compact-safe)

**Purpose:** everything needed to resume this round from zero context. If the conversation compacts, READ
THIS FIRST, then `BUGROUND_COORDINATION.md` (the agent-facing rules + file lanes).
**Last updated:** 2026-07-15 — **ROUND COMPLETE.** (An earlier version of this line said "after slots A/B/E
landed; C + G in flight" and survived into the merge commit — a stale doc asserting a state that had long
since changed. That is the exact species of artefact this round spent itself fighting; fixed here.)

## ⏹ FINAL STATUS — read this before anything below

**All 9 bugs + the voice requirement are DONE, merged, and live-relay-enabled. 13 slots ran (A,B,C,D,E,F,G,
H,I,J,K,L,M).** The per-slot sections below are the durable record of *how* and *why*; this block is *where
it ended up*. Where they disagree, this block wins.

| | |
|---|---|
| **master** | `c0b0274` — **NOT PUSHED.** 33 commits ahead of origin, because master also carries the Tor stability+speed and comment-notifications workstreams unpushed. **Pushing publishes all three — needs explicit user OK.** |
| **Round commits** | `4081a29` client · `f6492e1` relay (both gates) · `0343ed2` merge · `1340504` flag flip + test re-point · `c0b0274` honest "✓ Posted" toast |
| **Verified (serial, quiet tree)** | typecheck clean · jest **275 suites / 2960 passed / 0 failures** · lint = the 2 known pre-existing baseline errors only (`OnboardingScreen.test.tsx:20`, `research/fmd/prototype.test.ts:67`) |
| **Relay** | **REDEPLOYED + VERIFIED** 2026-07-15 20:16 box time. Binary `62ef1ab16d2d2098`; `allowed_kinds` 43 incl. **30351**; `blind_required: true`; `max_content_length` 524288; NRestarts=0; no error-level entries. Backups: `/etc/stiq-relay/config.json.bak-20260715-201619`, `/usr/local/bin/stiq-relay.bak-20260715-201619` |
| **Flags now ON** | `LAZY_MEDIA_BLOBS` · `SCOPED_CHANNEL_SYNC` |
| **Flags deliberately OFF** | `PIN_LOCK_UI` · `AUTHOR_NOTE_ENABLED` · `LOCK_ON_BACKGROUND` · `IDLE_LOCK_ENABLED` (bugs 4/5/6/7 — these are the *feature*, not a pending rollout) |
| **APK** | `D:\stiq\stiq-9bug-round-c0b0274-arm64.apk` (93.7 MB). Bundle verified: `✓ Posted` + `STIQBLOB` present; `"Your post is live in the community feed."` and the false duress promise **absent in both ASCII and UTF-16**. (Hermes stores non-ASCII strings UTF-16 — an ASCII grep for `Fetching over Tor…` gives a FALSE NEGATIVE.) |
| **ONLY THING LEFT** | **On-device smoke.** No device was attached. Bugs 1/3/4 + media are UI-thread/animation/Tor behaviours **jest structurally cannot see**. Highest-risk signal to watch for: **a picture failing to post** = a relay gate still refusing 30351. |

**Two late slots are NOT described in the per-slot sections below** (they ran after the merge; full detail is
in the memory entry `stiq-9bug-round-2026-07-15.md`):
- **Slot L — re-pointed the ship-dark tripwires after the flag flip.** The flip broke 19 tests in 4 suites
  and they were **RIGHT** to break: they were deliberate tripwires ("is committed OFF — the tripwire on an
  accidental flip"). Mirrored the arrangement (ON suites read the committed config + carry the tripwires;
  OFF suites moved to `jest.mock` and still assert the rollback — OFF is not vestigial, it is what a
  community with no shared key gets). Closed TWO real coverage gaps: the ON publish path had **no
  committed-config proof** (the mocked tests assert their own mock back to themselves), and the repro's
  VOICE/MIXED tests **passed after the flip while asserting nothing about it**. Mutation 7/7.
- **Slot M — the honest "✓ Posted" toast** (`src/ui/Toast.tsx`, declarative: one `nonce`, no `toast()` fn a
  call site could misuse; `AppSnapshot.postsDelivered` increments ONLY in `confirmDelivery`). Feed posts
  only. Mutation 13/13. **⚠️ The lead's brief was WRONG A THIRD TIME:** it claimed "there is no confirmation
  anywhere" — but `SendProgress.tsx:119-121` **already renders a card `✓`** on `confirmed`;
  `if (!status) return null` is what happens AFTER the confirm-linger sweep, not instead of one. The lead
  read ONE LINE and concluded. The toast is still correct, for a better reason: bug 1's own fix means the
  outcome lands SECONDS later, after the composer closed and the user scrolled away — a card signal cannot
  reach someone who isn't looking at the card.

## Mission

User reported 9 bugs (their numbering skips — two items are labelled "4", so it's 9 items across 8 slots),
plus a 10th requirement added mid-round (voice lazy-loading). Lead (main session) investigates and reviews;
Sonnet/Opus subagents implement, **one agent per bug, max 2 concurrent**. Agents ask the lead when stuck;
the lead reviews every result before acceptance.

**Worktree:** `D:\stiq\.claude\worktrees\stiq-9bug-round` · **branch:** `claude/stiq-9bug-round` (off master
@768b123). `client/node_modules` is a **junction** to the main checkout — **NEVER npm install/ci/dedupe here**
(see `client/CLAUDE.md`, the @noble/hashes trap). typecheck/test/lint are fine.
**Nothing is committed yet.** Nothing has been pushed. No APK built this round.

## User decisions (made explicitly — do not relitigate)

1. **Pictures → separate typed `KIND_PICTURE = 30351` event**, fetched on tap. User was shown that this
   leaks "which posts carry pictures" + "which reader fetched which picture" to the relay and **accepted
   it**. Fetch must be built as **fetch-by-ID*S*** (array param) so decoy cover-fetches can layer on later.
2. **Channel sync → scope to joined + decoy cover set** (reusing `buildCoverSet`/`MIN_DECOY_POOL`/frozen
   pool from `subscriptionPlan.ts`), falling back to the firehose below the decoy-pool floor.
3. **PIN → lock on cold start only.** No idle timer, no lock-on-background. User was shown this reverses
   "security finding #22" and accepted it.
4. **Voice gets the SAME mechanism as pictures** (added mid-round): *"when the play button is clicked, it's
   a loading screen fetching from tor, and the backend mechanism is the same as that with pictures."*
   → ONE shared blob mechanism, not a parallel system.
5. **Agents:** Sonnet at ≤high by default; **Opus permitted when the task is big enough**. User explicitly
   asked for Opus xhigh on bug 8 and Opus on bug 9, and later: *"consider running opus agents when you can."*

## Verified diagnoses (the lead confirmed each IN THE CODE — trust, don't re-derive)

| # | Finding |
|---|---|
| 1a | `ComposerScreen.tsx:337-339` `pendingPicBytes` ran `mediaRefs.reassemble(content)` — rebuilding the full ≤48KB base64 — **on every keystroke**. = typing lag. |
| 1b | `ComposerScreen.doPublish` awaited `onSubmit` and held a blocking `'posting'` overlay for the whole Tor blind draw (ceiling 20s), while `AppRuntime.post`'s comment **falsely claimed** onSubmit was fire-and-forget. = publish lag. |
| 2 | Pictures are base64-**inline** in the post body, ≤48KB (`pictureRules.ts:40`; `MAX_PICTURE_BYTES=64KB` `picture.ts:31`), arriving over Tor with the feed REQ whether or not tapped. |
| 3 | ⚠️ **THE LEAD'S ORIGINAL DIAGNOSIS HERE WAS WRONG — corrected by Slot F.** The lead wrote "PictureChip never unmounts, the blank is only a fake delay". The fake delay (`780 + random*480`ms, `:109-117`) and the fake "Fetching over Tor…" caption (`:188`) were real findings. But the **blank was structural**: `PictureChip` had two render branches — an idle chip, and a stage whose animated height **starts at 0** — and the tap **swapped** one for the other. The chip vanished and a 0-height box grew in its place. C's real fetch did not touch this; the blank survived C's work intact. **Lesson: the lead's "trust this, don't re-derive" instruction was wrong on this row; F re-derived anyway and found the truth.** |
| 4 | `App.tsx:1301` calls `lock()` on AppState `'background'` → OS photo picker backgrounds the app → locks **before** the user picks. `AppShell.tsx`'s `renderScreen()` `switch` then fully unmounts `MainScreen` (composer state is local `useState` → destroyed); unlock mounts a **fresh** `MainScreen` → feed. `PictureComposer`'s `isMountedRef` guards silently discard the picked photo. Idle timer: `AUTO_LOCK_MS = 5*60_000` (`config.ts:24`). |
| 7 | Author's note = a **kind-1111 pinned comment** (`feed/pinned.ts`, `stiq-pin` tag), rendered only in the post **detail view** (`MainScreen.tsx:2137-2170+`), not the feed card. Relay **does** enforce length (`relay/internal/policy/organizer.go:467-485`). |
| 8 | Channels (NIP-53 kinds **1311/30311**) are inside `FEED_KINDS` → **every channel's messages pulled unscoped**, regardless of membership. NIP-29 groups are already correct (`AppRuntime.openGroup/closeGroup` + `App.tsx:1443-1465`) — **copy that pattern**. Also unscoped in the cold path: DM gift-wraps, self-profile (limit 500). |
| 9 | `HANDLE_SUGGESTIONS` = **10 hardcoded strings** (`OnboardingScreen.tsx:65-68`). Real gradient cause: grid was 8 constants with **index 0 pre-selected** → every non-shuffling member wore the byte-identical gradient. Name collisions resolve **silently**: a losing claimant sees their own name while everyone else sees a bare npub. |
| voice | Same inline-base64 design as pictures but **heavier**: `MAX_VOICE_BYTES = 200KB` decoded (~267KB b64). Kinds 1222/1244 in `FEED_KINDS`. `inlineMedia.ts` + `mediaRefs.ts` **already** treat pic+voice as one token family; the split is only at the leaf (`PictureChip` lazy vs `VoicePlayer` eager). `PostCard.tsx:155` bypasses `RichText` for standalone voice posts. |

## Slot status

| Slot | Bug | Model | Status |
|---|---|---|---|
| A | 1 — composer + publish lag | Sonnet | ✅ **DONE, accepted** (after 1 rejected round) |
| B | 9 — randomness + collision warn | Opus | ✅ **DONE, accepted** (verified: 12 tests pass) |
| E | 7 — author's note ship-dark | Sonnet | ✅ **DONE, accepted** |
| G | 4 — PIN lock triggers | Sonnet | ✅ **DONE, accepted** (security flag raised — see below) |
| C | 2 — shared lazy blob mechanism + pictures | Opus | 🔄 **IN FLIGHT** (keystone) |
| H | 5+6 — PIN UI ship-dark | Opus | 🔄 **IN FLIGHT** |
| F | 3 — picture card transition | Opus | ⏳ queued — **blocked on C** |
| I | voice → onto C's mechanism | Opus | ⏳ queued — **blocked on C** |
| D | 8 — sync scoping | Opus **xhigh** | ⏳ queued — conflicts with C on `contracts/index.ts` |

**Wave order:** W1 A+B ✅ · W2 C+E (E ✅, C running) · W3 D+F · W4 I+G (G running early) · W5 H.
**Dependency rules:** C is the keystone — F and I both consume its mechanism; the "loading circle fetching
from Tor" is only *truthful* after C. C and D both touch the firehose kind set in `contracts/index.ts` →
never concurrent. H follows G (both touch PIN + `config.ts`). B (OnboardingScreen) had to precede H.

## What landed (accepted work)

**Slot A — bug 1.** `mediaRefs.realTailFor()` (O(1) tail lookup) + exported pure `pendingPictureBytes(body,
media)` scanning the **compact** body — no per-keystroke reassemble. Verified `stats`/`countInlineMedia`
were already cheap. For 1b: `App.tsx`'s `onSubmit` now calls `runtime.post()` **fire-and-forget** with a
`.catch(postFailureAlert)`; `AppRuntime.post` itself is **unchanged** (its promise contract + 9 test files
depend on it) — the fix is one layer up. Deleted the `'done'` success overlay entirely (see rejection
below), `POST_DELAY_MS`, `resetToFresh`, 15 orphaned styles.
- **Agent caught 2 things the lead's brief got wrong:** (1) closing unconditionally would **delete the
  draft and destroy the user's text on every rate-limited post** (draft is deleted before `onSubmit`; the
  rate-limit gate rejects synchronously) → it now waits only for a *refusal*; (2) `PUBLISH_CEILING_MS` is
  **not dead** — it now bounds the refusal verdict, retuned **20s → 2s**, kept as a tripwire so the
  contract can't rot back into a comment. Also closed a latent double-post window (latch moved to the tap).
- Mutation-tested its own suite (removing `onClose()` fails 3/4; re-adding the false "Posted" fails 2/4).

**Slot B — bug 9.** New `profile/handleWords.ts`: 120 adjectives × 160 nouns = **19,200** candidates
(was 10); lists disjoint (no "Cedar Cedar"), quiet/natural register, no real-world referents, non-human
nouns. New `util/random.ts` `randomFloat()` from the existing **CSPRNG** (`randomBytes` →
`crypto.getRandomValues`) — `Math.random()` is weakly seeded on Hermes. `gradient.ts`: default rand →
`randomFloat`; angle **8 anchors → 24** (old 8 a strict subset, so GradientMaker's detented slider still
reads truthfully). Onboarding grid now **generated per device** (kills the shared default — the real bug).
- **Collision warning design:** onboarding check is **vacuous** (phonebook is empty pre-sync) → built none;
  removed the copy's false *"only you can change it"* claim; a test pins that no fake `available|taken`
  badge creeps in. Real warning: `DisplayNameStore.nameConflict()` → `Profile.nameConflict` (self only) →
  banner on the member's **own ProfileScreen** with a CTA into the existing rename editor. Naive
  `ownerOf(myName) !== myPubkey` **false-positives** before your first post round-trips → it seeds
  arbitration with your own claim. Both branches tested.
- **Deliberately did NOT build a gradient warning** (user had asked for one): gradients are latest-wins
  *per pubkey* — uncontested — so "conflict" could only mean visual similarity, which is inevitable,
  harmless and unfixable; a constantly-firing warning with no remedy is worse than none. **Surfaced to the
  user; they have not overridden it.**
- Out-of-lane (flagged, lead verified disjoint from A): `util/random.ts` append; 2 lines in
  `AppRuntime.getProfile`. Also `profile/profile.ts`, `profile/components/ProfileScreen.tsx` (unclaimed).

**Slot E — bug 7.** Flag `AUTHOR_NOTE_ENABLED = false as boolean` in `config.ts`. Gated 3 surfaces in
`MainScreen.tsx`: the note/edit block, the "view prior edits" entry, and the edit-history `Modal` itself
(defense-in-depth). +15/−3, nothing deleted. Durable-write path untouched — a queued `PendingPinnedWrite`
from a prior session still drains. Tests split into `.off.` / `.on.` files (module-level `jest.mock` of
config, per `MainScreen.backhandler.test.tsx`) because `jest.resetModules()` + dynamic require desyncs
React's module instance from the test renderer's → `useState` null crash.

**Slot G — bug 4.** Two flags in `config.ts`: `LOCK_ON_BACKGROUND = false`, `IDLE_LOCK_ENABLED = false`.
`App.tsx`'s background `lock()` call **preserved verbatim**, wrapped in `if (LOCK_ON_BACKGROUND)`;
`autoLockMs: IDLE_LOCK_ENABLED ? AUTO_LOCK_MS : Number.POSITIVE_INFINITY` wired into the `AppRuntime`
construction. `AutoLock`'s timer mechanics untouched + one real guard added: `arm()` treats a non-finite
`timeoutMs` as "never auto-lock" — **necessary**, because `setTimeout(fn, Infinity)` coerces the delay to 0
and would fire IMMEDIATELY. Fixed the stale "default 60s" comment and removed the **fictional biometric
prompt** references (no biometric implementation exists anywhere; still referenced in `keys/*`,
`app/README.md` — out of G's lane, left alone).
- **Audit result:** exactly TWO production lock triggers existed — `App.tsx:1301` (background) and
  `AutoLock`'s internal idle timer (which calls `AutoLock.lock()` directly, NOT `AppRuntime.lock()`, so it
  never hit `forgetCached()`). **The picker loop and the idle re-lock were INDEPENDENT bugs** — the lead's
  "4b subsumes 4a" reasoning was right about the picker but G correctly fixed both rather than assuming.
- Cold start verified, not assumed: `AutoLock.state` starts `'locked'` as a class-field default and is
  **never persisted** — a fresh process always constructs a locked AutoLock.
- Testing judgement: a true App.tsx AppState-integration test is **infeasible** here —
  `tryCreateSecureStorage()` always throws under Jest, so `AppRuntime.enrolled` can never be `true` and the
  handler early-returns before the lock call, both before AND after the fix (so such a test couldn't
  distinguish them). Pinned at the unit level in `lock/autolock.test.ts` instead, matching the repo's
  existing pattern (`__tests__/App.test.tsx` is one smoke test; `AppShell`/`route.ts` tested as pure units).

### ⚠️ Security flag on Slot G — RAISED, INVESTIGATED, RESOLVED (keep this record)
An automated scanner flagged G's output as a **[Security Weaken]**: it disables PIN re-lock on backgrounding
and idle (removing device-seizure protection, "security finding #22"), *"justified only by an unverified
'user decision' claim embedded in code comments rather than an actual user message."*
- **The authorization is REAL and is in the lead's transcript, twice**: (1) the user's original bug list,
  item 4 — *"make the PIN only unlock upon exiting the app and deleting it from the active apps, and not
  every 10 minutes or smth"*; (2) an explicit `AskUserQuestion` in which the lead **named** "security
  finding #22" and stated the change removes lock-on-background — the user chose **"Lock only on cold
  start"**. Disclosed, informed, consented.
- **Why the flag still fired, and it was right to:** the subagent only ever saw the lead's brief, which
  *asserted* "the user decided this" with no evidence. From inside the subagent's own transcript the claim
  genuinely was unverifiable — and it then wrote that unverifiable claim into **code comments** as
  justification. **Lesson for future briefs: when delegating a security-relevant change, pass the actual
  provenance (what the user said, and that the tradeoff was disclosed), not a bare assertion.**
- **Lead's audit of the diff:** scope is exactly what was authorized. Both flags `as boolean`, both `false`,
  one flip reverts. Nothing deleted. PIN vault, KDF, duress path, `LockController` untouched. No crypto or
  security primitive weakened.
- **Residual risk (must resurface when PIN returns):** with both triggers off, a phone seized while the app
  is open stays open. **Currently INERT** — Slot H is hiding the PIN from the UI entirely, and a lock screen
  that never renders protects nobody. It becomes live the day the user re-enables the PIN. **Do not let this
  decision persist silently into a PIN re-enable.**

**Slot C — bug 2 (keystone).** `KIND_MEDIA_BLOB = 30351` (**one generic kind**, not per-modality — the relay
learns "media", never which; `KIND_PICTURE` kept as a deprecated alias because `subscriptionPlan.ts` is
Slot D's lane). Blob ref promotes `mediaRefs`' trick to the wire:
`[[pic:256;64;l=cat;w=49152;STIQBLOB<64-hex>]]`. New: `feed/mediaBlob.ts`, `media/mediaBlobService.ts`,
`media/useMediaBlob.ts` (+6 suites, 86 tests).
- **Rejected a new `[[blob:…]]` token** — decisive reason: **the RELAY counts a post's media by this exact
  token grammar**; a new token would have silently stopped being counted, breaking a governance control
  relay-side. Reusing the tail also left `countInlineMedia`/`bodyForMeasure`/`mediaRefs` untouched and made
  backward-compat free. `inlineMedia.ts` needed **no changes** (its union was already pic/voice-symmetric).
- **`w=<bytes>` on blob refs:** without it, `AppRuntime.accountPictures`' `reduce(…weightBytes)` would meter
  a 72-char pointer → **every picture cap fails open, SILENTLY**. Malformed `w=` falls back to tail length.
- Collision-freedom **provable**: picture binaries start MAGIC `0x50` → base64 `U`; `S` ≠ `U`. Tested.
- Half-fail designed OUT: blob-first; a nostr id IS the event hash so signing yields the id locally (no
  network round-trip, preserving A's fix); `splitMediaBlobs` **throws and rewrites nothing** if any blob
  fails to sign, so a body can never reference a non-existent blob.
- `renderedMediaCache` deliberately NOT used for blob bytes — **the event store IS the cache** (durable,
  survives restart, sync `peek()`).
- Rewrote `picture.ts`'s relay-blindness guarantee rather than let it lie (it's now false for blob-backed
  pictures; user accepted).

**Slot H — bugs 5+6.** Flag `PIN_LOCK_UI = false as boolean`. Hid 4 surfaces: the whole Settings `SECURITY`
section (header included — PIN was its only row), the PIN-disable dialog, the onboarding PIN step + dot
chrome, and `resolveScreen` can no longer name `'lock'`. `AppShell.tsx` needed **no change** (its `'lock'`
case is simply unreachable). Both flags imported directly (`GUIDED_AUTO_LADDER` precedent) → **zero live-lane
crossings**. Restoration proven by adding `PIN_LOCK_UI: true` to `AppRuntime.test.ts`'s existing config mock:
**all 72 tests pass unchanged**, including the full lock→PIN→duress→wipe e2e.
- **⚠️ THE TRAP WAS WORSE THAN THE LEAD'S BRIEF SAID — `route.ts` alone does NOT fix it.**
  `AppRuntime.getSnapshot():3007` withholds the **entire heavy build** when `lock==='locked' && pinEnabled`.
  Cold start always constructs `AutoLock` `'locked'`, and `autolock.unlock()` is reachable ONLY from the
  LockScreen or enrollment. So a PIN-enabled member in a lock-screen-less build would route to the feed and
  be handed a **permanently EMPTY feed**. Fix: `loadPinEnabled()` returns `false` when the flag is off,
  putting them in the already-shipped, already-tested `pinEnabled===false` configuration. `savePinEnabled`
  deliberately NOT gated, so each member's real persisted choice survives byte-intact for a flag-on build.
  **Mutation-tested**: with the route gate but no `pinPrefs` gate, `pinLockDark.test.ts` fails 4/7 —
  including one where `resolveScreen` says `'feed'` while the feed comes back empty.
- **`completeEnrollment` guard** (`!isAddMode` → `!isAddMode && standardPin`): with no PIN step
  `standardPin` arrives `''`, and `setPins('')` would have **sealed the empty string into the hardware
  keystore as the device's real unlock PIN** (`verify('')` → `'standard'`, `isConfigured()` → true). A
  genuine security weakening AND a lie. Sealing nothing is truthful and leaves `isConfigured() === false`
  as exactly the signal a future re-enablement needs.
- Fixed two **false** strings rather than preserving them byte-identically: the PinStep footnote *"You can
  add a duress PIN later in Settings"* (no such screen exists) → *"Stored only on this phone."*, + a matching
  comment. Lead accepted: both are dark, so it costs nothing now and flag-on restores a step that tells the truth.

**Slot I — voice lazy.** `VoiceMessage` is now a lazy **reference** mirroring `InlinePicture`: `audioBase64`
→ `source: MediaSource` + `weightBytes`; regex gained `(?:;w=(\d+))?`; `extractInlineVoices` no longer holds
a payload. `VoicePlayer` consumes `useMediaBlob(voice.source, voiceDecoderFor(voice.source))`.
`playVoice(payloadBase64)` now takes the payload (a `VoiceMessage` may hold only a blob id).
- **`PostCard.tsx` and `VoiceComposer.tsx` needed ZERO edits** — `item.voice` and the composer preview both
  flow through the new type unchanged. The shared abstraction proving correct, not a gap. Both pinned.
- **Split decoder (the significant call):** a single capped decoder would have **silently stopped legacy
  standalone voice posts over `MAX_VOICE_BYTES` from playing** — they play today and their bytes already
  arrived. The cap now bounds what we **fetch** (blob), not what **arrived** (inline). `w=` is
  author-supplied and never trusted as a size gate. Mutation-tested (collapsing them back breaks 3 tests).
- **Voice byte-metering verified, not assumed:** nothing meters voice bytes (`extractInlineVoices` has 2
  callers; the only allowance is `AppRuntime:4381`, pictures-only) — so nothing can silently start metering
  ~0. `weightBytes` added anyway so a future voice allowance meters real bytes.
- The `w=` regex change is **load-bearing**: without it a split token stops matching and raw base64 renders
  as text in the feed. Mutation-tested (removing it kills 12 tests).
- UX: press play → spinner in the disc + "Fetching over Tor…" → **auto-plays when bytes land** (one press
  means play, not fetch-then-press-again). Duration + waveform ride in the token, so an idle clip looks real
  at zero cost. Tor drop → "Couldn't fetch voice · tap to retry" (↻); "Not connected" fails fast without a
  bogus REQ; corrupt bytes → ⚠ + disabled button. **Slot F must match this vocabulary for pictures.**
- Two fixes it made rather than left: native playback failure is now surfaced ("Couldn't play voice")
  instead of silently swallowed; a FlatList row recycled mid-playback now stops the old audio.

**Slot F — bug 3.** **One frame, never swapped.** A single `Animated.View` is mounted in every state; at rest
it's a transparent height-auto container and the chip draws the whole card (idle **pixel-identical** to
before). On tap the tween is pinned to the chip's **measured** height (`stageH.setValue(chipH.current)`) and
grows to the square on the existing 380ms `bezier(.2,0,0,1)`; the chip's face stays painted, pinned top, and
cross-fades out (200ms) while stage content fades up — **no commit where the chip is gone and the stage
hasn't arrived**. Failure *retreats* along the same path rather than snapping. `width`/`chipH` became refs
(nothing in render reads them) → one less re-render per layout per picture.
- **Zero-blank enforced by SAMPLING, not endpoints:** `PictureChip.transition.test.tsx` steps 16ms from the
  tap and asserts every frame — height ≥ chip height, never decreasing, ≤ square, always something painted.
- **Placeholder: none — a clean skeleton frame, NO wire change.** The expanding frame *is* the placeholder.
  C's average-colour idea would need a token-grammar change, and **the relay counts media by that exact
  grammar** — a relay-visible governance risk for cosmetics. Matches the user's literal ask.
- **The ring only appears when the load genuinely leaves the device** (new `crossesTor()` reads back
  `loadMediaSource`'s own no-network fast paths: inline / already in store / no service / Tor down). Legacy
  inline pictures and cache-clear re-taps expand and paint with **no ring, no caption** — otherwise it'd be
  "the original lie in miniature". Ring stays indefinite; no delay reintroduced (verified C removed it).
- **Fixed a real divergence from VoicePlayer:** the chip showed `↻` for EVERY failure → now `↻` retryable,
  `⚠` not, tile quiet on dead (matching `playBtnDead`).
- **Fixed a latent bug:** the chip's `subscribeRenderedMedia` never covered FlatList **row recycling**, so a
  reused row kept a stale expanded `stageH` and the next tap snapped open with no tween. Collapse now drives
  off the shared hook's `idle` state — the one place that decides a card has no artifact.
- Also: retry live the instant failure is readable (was swallowed for the collapse tween); memoized
  `indexedPngDataUri` (a 256² picture re-encoded a **768² PNG on every render**).
- **Mutation-tested 7 mutants, all caught** — incl. "stage starts at height 0" (3 fail), "chip unmounts when
  stage takes over" (8 fail), "re-introduce the 780+random*480 delay" (11 fail), "claim Fetching over Tor
  for a local decode" (2 fail).

### 🔴 HAZARD — re-enabling the PIN later needs a MIGRATION (do not lose this)
Members who **enroll while the PIN is dark have no PIN configured**. `loadPinEnabled()`'s persisted default
is `true`. So naively flipping `PIN_LOCK_UI` back on routes them to a LockScreen **no PIN can unlock —
bricked**. This is inherent to shipping dark, not to H's design; H's `isConfigured() === false` choice is
what makes a migration *possible* (sealing `''` would have left no signal at all). **Any future PIN
re-enable MUST first handle `isConfigured() === false` members** (force `pinEnabled=false`, or route them
through a set-PIN flow). Also note: the **duress panic-wipe is inert while dark** — its only trigger is a PIN
typed into the LockScreen. Code intact and tested; the coercion defence simply has no reachable trigger.

**ALSO on this checklist (Slot M, added after the merge):** the new **"✓ Posted" toast would render OVER a
future LockScreen** — effectively announcing *"this device just posted"* to whoever is holding the phone.
Unreachable today (`PIN_LOCK_UI` dark ⇒ no lock screen renders). **The obvious guard is a TRAP:** a bare
`lock === 'locked'` check would **silently disable the toast entirely and forever**, because `AutoLock`
starts `'locked'` on every cold start and, with the PIN dark, nothing ever unlocks it. The correct predicate
is `lock === 'locked' && pinEnabled` — which is exactly `route.ts`'s existing decision: **REUSE it, do not
duplicate it into App.tsx** (this repo's documented divergence trap). M deliberately shipped no guard rather
than a wrong one, and put it here instead.

**Slot D — bug 8 (final bug).** Kind **1311** (channel *messages*) leaves the unscoped firehose for a
membership-scoped `channels` sub with a decoy cover set; kind **30311** (channel *definitions*) **stays on
the firehose**. Ship-dark behind `SCOPED_CHANNEL_SYNC = false as boolean`.
- **Verified the lead's 30311/1311 asymmetry hypothesis against the UI — it holds.** `listChannels()`
  (directory), `buildProfile` (`profile.ts:72`, a member's owned channels) and `NotificationsScreen`'s
  "OTHER" section all read 30311 **from cache for channels you haven't joined**. It's one addressable event
  per channel. Scoping it saves ~nothing and **breaks discovery**.
- Standing `channels` sub `{kinds:[1311], '#a': cover, limit}` + per-channel `channel:<coord>` sub on
  open/close (mirrors `openGroup`/`closeGroup`). **Below `MIN_DECOY_POOL` non-joined channels it degrades to
  unscoped** — never a bare `#a: [my channels]`. **Limit-only, never `since`** (the `buildLiveFeedFilter`
  rule: scoping *who* we ask about must not change *whether* we're told).
- **Reuse, not a second mechanism:** generalized `buildCoverSet(me, pool, count)` →
  `buildCoverSetFor(key, mine[], pool, count)`; the original is literally its `mine=[me]` case (pinned).
  Frozen pool namespaced `chan:${me}` — sharing the key would poison one universe with the other's values.
- **🔴 THE BLOCKER D DISSOLVED: `SUBSCRIBED_KINDS` derives from `FEED_KINDS` and is the connection-wide
  INGEST gate.** Naively dropping 1311 from `FEED_KINDS` makes `RelayClient.ingestEvent` **reject 1311 on
  EVERY sub — including the new scoped ones**, silently (rejected events just never reach the store). Fix:
  leave `FEED_KINDS` untouched (it's the unscoped baseline) and derive `FEED_KINDS_SCOPED_CHANNELS`; the
  flag choice lives in `subscriptionPlan.ts`. Contracts stays a leaf; all its tests pass unchanged.
- **Decoys must be INERT:** scoped `deriveNotifications` + live `notifyChannel` to the member's own channels
  — otherwise cover traffic would fire **real push notifications from ~4 arbitrary channels**. Caught by its
  own mutant M9. Also added kind **10009 to the notification cache key** (without it, following a channel
  never refreshed the list). Caught by M10.
- **Accepted leak (documented in `config.ts`):** `#a` length reveals *how many* channels you're in, never
  which. Joined channels badge/notify **exactly as today** (that's why a standing cover sub, not open/close
  alone); non-joined channels stop notifying — which is the ask.
- **Found its own test was FLAKY (25%) via mutation testing:** `fnv1a` disperses poorly over a long shared
  prefix with short *variable-length* suffixes; its `CH(n)` fixture made two length-groups sort as blocks.
  A fixture artifact, not an implementation bug (real coordinates have distinct 64-hex owners + fixed-length
  `d`). Fixed to realistic coordinates + pinned `me`; 5/5 deterministic.
- Out-of-lane (flagged): `MainScreen.tsx` (+~20 lines, an exact structural mirror of the existing
  `openGroup` effect — without it a channel reached from a profile/embed/deep-link opens **blank**);
  `AppRuntime.deriveNotifications`/`handleIncomingEvent` (decoy inertness + the 10009 cache key);
  retired the `KIND_PICTURE` alias.
- **Mutation: 14/14 caught** — incl. fix-undone (3), 30311-also-scoped/discovery-broken (6), below-floor
  bare `#a` (1), standing-sub `since` (2), live-pool-not-frozen (1), un-namespaced pool (3),
  decoys-as-notifications (2), no-resubscribe-on-reconnect (1). jest **2820** (+48).

### 🟠 GAP D FOUND — channel posts still inline their media (Slot K dispatched)
`mintMediaBlobs` runs **only on the `PendingWrite` path** (`PendingPostWrite|PendingCommentWrite|
PendingPinnedWrite`). `postToChannel` signs directly via `signChannelMessage`, so **channel broadcasts still
carry inline ≤48KB pictures + ≤267KB voice** — the exact bug the round set out to fix, surviving on one
surface. The *render* side is already lazy everywhere (channel messages flow through `RichText` →
`segmentInlineMedia`), so this is purely **publish-side**.
**⚠️ Non-obvious constraint K must resolve:** channel kinds are signed by the **BOUND NPUB on purpose**
(deliberately excluded from `blindContentKinds`, role-gated by GroupGuard). So the blind path's *free*
unique-key property (a blind event is signed by its spent token's secret; a token is spent once) **does not
apply to channels at all** — and J already established that a shared key makes tagless addressable blobs
**silently delete each other**. "Channel media must stay inline for this reason" may be the correct answer;
K was told that is a legitimate finding, not a failure.

**Slot K — channel posts onto the blob split.** D's gap was real (`postToChannel` at `AppRuntime.ts:4900`
signed via `signChannelMessage` → `identity.sign` → `publishOptimistic`, never touching `mintMediaBlobs`).
**Channel media now splits.**
- **🔴 THE LEAD'S BRIEF WAS WRONG — a category error, and K caught it.** The lead wrote that the blind path's
  free unique-key property "does not apply to channels at all" because broadcasts are bound-npub signed, and
  invited K to conclude channel media must stay inline. **It applies fully.** The lead conflated **two
  different events**: `mintMediaBlobs` signs blobs with `this.feedSigner` **unconditionally — it never reads
  `intent.type`** — and the blob is a *separate* kind-30351 event. The relay gates each event on **its own
  kind**: 30351 → `blindContentKinds`; 1311 → GroupGuard + bound npub. So the 1311 keeps its bound npub and
  role check, the blobs keep their per-spent-token throwaway keys, and neither constrains the other.
  **Zero new relay work needed** (30351 in `blindContentKinds` was already a prerequisite for the feed path);
  1311 stays OUT of it, nothing new is tokenized.
- **Real cost, now documented in code:** channel pictures **now spend blind tokens** (inline ones spent
  none). That's why `PendingChannelWrite` exists — a broadcast's *media* can now exhaust, so it needs the
  placeholder/failed/Retry/drain machinery. The old "channel writes can't exhaust tokens" comment is
  rewritten.
- **Trap caught:** `coercePendingWrite` falls through to `type:'post'` for unrecognised intents — a channel
  intent without its own branch would recover from a restart by publishing the broadcast **into the public
  feed**. Branch + test added.
- Design: ONE blob path. `postToChannel` keeps its original 3 lines **verbatim** for anything that won't
  mint (flag off ⇒ always); a minting broadcast detours to `postToChannelWithBlobs` → `renderPlaceholder` →
  `signPendingWrite`. Extracted `blobPayloadsFor`/`canMintMediaBlobs`/`mintsMediaBlobs` as the **one**
  predicate the mint and the path choice share (touched J's `mintMediaBlobs` minimally rather than
  duplicating; J's suites pass unchanged).
- **Mutation: 5 mutants, 4 caught, 1 SURVIVED and exposed a real weakness in its own suite** — the flag-off
  test asserted *post-hoc*, but a placeholder is transient (discarded when the real event signs), so it
  passed either way. Rewritten to assert before the await → now caught. (This is the right behaviour:
  report the survivor, fix the test.)

### 🔴🔴 LEAK LANDMINE — DO NOT sweep the remaining compose paths naively (K's find, nobody else flagged it)
`sendDM` seals the body into a **NIP-17 gift wrap**; `postToGroup` seals under the **space key** when `enc`
is set. **Blobbing those would lift the picture OUT of the encrypted envelope and publish it in the clear as
a public kind-30351.** Channels are safe to split **only because they are plaintext by design**
(`channels.ts:139` — `enc` is never passed). Any future slot touching these needs an explicit `enc` guard.

| Path | Carries media? | Verdict |
|---|---|---|
| `postToChannel:4900` | yes | ✅ **DONE (Slot K)** — plaintext by design |
| `editChannelMessage:4911` | yes | Should split. **Also meters no pictures today — pre-existing hole: adding a picture via edit is unmetered.** K reported rather than fixed (routing it through `signPendingWrite` would silently *start* metering edits = a governance behaviour change, flag-off too). |
| `commentOnChannelMessage:~4337` | yes | Should split. Not done. |
| `postToGroup:5416`, `editGroupMessage`, `replyToGroupMessage` | yes | **ONLY if `enc` is undefined** ⚠️ |
| `sendDM:5874` | yes | **MUST NEVER SPLIT** ⚠️ |

## ✅ CLEAN VERIFICATION — lead's own pass on a QUIET tree (all agents finished), 2026-07-15
```
typecheck : CLEAN
jest      : 271 suites · 2855 passed · 1 skipped · 0 FAILURES     (baseline 2497 → +358)
lint      : 2 errors — EXACTLY the known pre-existing baseline, both in files nobody touched:
            OnboardingScreen.test.tsx:20 (unconfigured `import/first` rule)
            research/fmd/prototype.test.ts:67 (unused `dk`)
            (2884 warnings = repo-wide house-style baseline noise, unchanged)
```
Relay (`D:\stiq\relay`, separate from the client worktree): **both** changes build; `go test
./internal/policy/... ./internal/config/... ./internal/relayapp/...` all pass.
**This is the authoritative number — the per-slot totals (2505/2554/2557/2646/2651/2723/2727/2770/2772/2820)
were taken off a shared tree with peers mid-edit and are NOT evidence.**

## Open items / flagged, NOT yet done

- ~~**Gradient conflict warning**~~ — **CLOSED 2026-07-15: user decided SKIP IT.** They originally asked for
  it, were shown Slot B's reasoning, and accepted: gradients are uncontested (latest-wins per pubkey, nobody
  can take yours), so a "conflict" could only mean visual similarity — inevitable at community scale, with
  no remedy to offer; a constantly-firing warning with no fix would erode attention on the **name** warning,
  which flags a real, invisible, fixable loss. Decisive point: the repetition the user actually observed was
  **the shared pre-selected default gradient**, now fixed at its source. **Do not rebuild this without a new
  user request.**
- **Name-conflict banner is passive** — user must visit their own profile to see it. An active nudge
  (feed banner / notification) needs MainScreen or App.tsx — another lane. Lead to pick up after PIN slots.
- **Draft-name preview at rename time** — `nameConflict(pubkey, name?)` already supports it; needs the
  store threaded into ProfileScreen via MainScreen. Not built.
- **`postRules.ts:54-56` comment is STALE** — claims the relay doesn't length-check the author's note; it
  does (`organizer.go:467-485`). In nobody's lane. Same species of lying comment that hid bug 1.
- **`lock/autolock.ts:4`** says "default 60s" (real: 5 min from config); `autolock.ts` + `lock/README.md`
  reference a **biometric prompt that does not exist** anywhere in the codebase. Slot G was told to fix
  what it touches.
- **No "change PIN" / "set duress PIN" UI exists**, yet `OnboardingScreen.tsx:1027` promises *"You can add
  a duress PIN later in Settings."* — a false promise. Relevant to Slot H.
- **Voice has no organizer rules doc** (pictures have `stiq:picture-limits`); only a single `allowVoice`
  boolean + hardcoded caps. Out of scope this round — noted for later.

## Verification plan (IMPORTANT — do not trust agent-reported numbers)

Agents share this worktree, so their jest totals are **mixed** and one slot has seen transient failures in
another's in-flight files (e.g. `PictureChip.test.tsx` while C works). Reported numbers so far: baseline
**2497** → A ~2505 → B **2554** → E **2557**. **None of these are proof.**
**The lead must run ONE clean pass on a quiet tree at the end:**
```sh
cd D:/stiq/.claude/worktrees/stiq-9bug-round/client
npm run typecheck && npm test && npm run lint
```
Known **pre-existing baseline** lint errors — do NOT chase: `OnboardingScreen.test.tsx:20` (unconfigured
`import/first`), `research/fmd/prototype.test.ts:67` (unused `dk`).
Then: on-device smoke test (arm64 APK per `client/CLAUDE.md`) is the only thing that proves bugs 1/2/3/4 for
real — they are all UI-thread/perf/Tor behaviours jest cannot see. User has a history of on-device rounds
catching what green tests missed (see the UI-freeze memory).

## Rules the lead is enforcing on every agent

1. Stay in your file lane (table in `BUGROUND_COORDINATION.md`); 2 agents max concurrent.
2. Ship-dark = flag + conditional render, **never** deletion (`NATIVE_SCHNORR_VERIFY` / `apkUpdatesEnabled`
   precedents). `as boolean`, not `as const`. Append to `config.ts`; never reformat it.
3. **Rewrite every comment you invalidate.** A comment asserting the opposite of behaviour is exactly how
   bug 1 survived — Slot A reproduced that failure mode and was sent back for it.
4. Green typecheck/test/lint before reporting; report the jest total and flag out-of-lane needs instead of
   guessing.
5. Never `new URL()` at runtime (Hermes) — use `client/src/util/url.ts`.
