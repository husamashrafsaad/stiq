# UI/UX fix round — plan of record

> **STATUS: ALL 8 APPLIED.** tsc clean · jest **277 suites / 2975 passing** (baseline was 275/2969 —
> +2 suites, +6 tests, nothing broken) · lint still exactly the **2 errors inherited from master**.
> **NOTHING IS DEVICE-VERIFIED.** See §5 for what changed against this plan and what is still owed.

8 reported points, investigated against the tree at `370b0e1`. Every mechanism below was read out of
the code, not inferred from the symptom. Where a diagnosis is a **hypothesis** rather than something
I proved, it says so — two of these can only be confirmed on hardware.

**Read §0 first.** Two of the eight interact, and doing them in the wrong order ships a regression.

---

## §0. Ordering and coupling — the part that bites

**#4 must not land before #2.** The bottom-right `⤢` button (#4, "useless, remove it") is today the
*only reliable* way into the fullscreen viewer, because the double-tap that's supposed to replace it
(#2) is broken. Delete `⤢` first and the viewer becomes unreachable for any user whose double-tap
doesn't register. **Order: fix #2 → verify → then remove #4.**

**#1 is a prerequisite for #2 being usable, not just polish.** The reason double-tap is hard to land
isn't only the timing window — it's that the first tap produces *no visible acknowledgement*, so
there's nothing to time the second tap against. #1 and #2 are one fix wearing two hats.

**#3's "unresponsive" is not a button bug.** See below — it's a blocked JS thread. Fixing the button
styling alone would make it *look* responsive while still freezing. Both halves are required.

---

## §1. The eight points

### #1 — Picture card gives no feedback on tap-to-load
- **Where:** `PictureChip.tsx:314-316`
- **Mechanism:** `style={s.chip}` is a static style object. `Pressable` supports a
  `({pressed}) => …` function form; this doesn't use it, and there's no `android_ripple`. Between
  touch-down and touch-up there is literally zero visual change. The first feedback is the
  `expand()` tween (`PictureChip.tsx:155-183`), which only starts on *release* and takes 380ms
  (`EXPAND_MS`, `:59`) to read as motion. For pictures that don't cross Tor (`crossesTor()`, `:87-92`)
  there's no spinner either, so that tween is the only signal at all.
- **Fix:** `style={({pressed}) => [s.chip, pressed && s.chipPressed]}` + a `chipPressed` entry
  (`opacity: 0.7`). Mirrors the existing quieted-disc idiom (`tileDead`/`playBtnDead`).
- **Risk:** none. Same-tick style swap, no interaction with the tween.
- **Tests:** none touch this. All three `PictureChip.*.test.tsx` files call `.props.onPress()`
  directly and bypass RN's press machinery, so this is neither covered nor breakable by them.

### #2 — Double-tap doesn't open the viewer instantly
- **Where:** handler `PictureChip.tsx:269-273`, binding `:350-352`
- **Mechanism:** hand-rolled detector (no `react-native-gesture-handler` anywhere in the tree). Two
  compounding causes: (a) the 300ms window is measured from `onPress`, i.e. **release**, so each tap's
  down-up dwell plus old-architecture bridge latency (`newArchEnabled=false`) is charged against the
  budget before JS even timestamps it; (b) no first-tap feedback (#1), so the user is timing blind.
  The "double-tap to open" hint fades after 2200ms (`hintOpacity`, `:233-241`), so anyone who pauses
  to actually look at the picture loses the only cue that double-tap is required.
- **Fix:** timestamp on `onPressIn` (touch-down) instead of `onPress`; widen 300 → 400ms. Land #1
  together with it.
- **Risk:** a wider window slightly raises the chance two deliberate single taps read as a double.
  Acceptable: the only action is "open the viewer", which is cheap and trivially reversible.
- **Tests:** none exercise `tryOpen`.

### #3 — Viewer's X and "save to PNG" are unresponsive with no feedback
- **Where:** X `PictureChip.tsx:391-393`; Save `:410-412`; handler `savePng` `:281-295`
- **Mechanism — two causes:**
  1. Same missing pressed-state as #1 on both buttons. (`hitSlop` is fine — 10 and default — so it is
     *not* a hit-area problem.)
  2. **The real one: `savePng` blocks the JS thread.** `:289` calls `indexedPngDataUri`
     (`media/png.ts:154-161`) **synchronously**, before the only genuinely async step. That path runs
     `encodeIndexedPng` → `zlibStored` (`png.ts:68-82`), which pushes an RGB buffer of up to
     ~1024×1024×3 ≈ **3.1 MB one byte at a time** via `out.push(raw[i+j]!)` in a nested loop, then
     `chunk()` (`png.ts:58-65`) spreads that whole buffer *again* into an array literal
     (`[...u32be(...), ...body, ...]`). No yield anywhere. On old-architecture RN this blocks **all**
     touch dispatch — which is precisely why the X "also" feels dead: it isn't dead, the thread is
     busy. Verified by reading `png.ts:59-82`.
- **Fix:** (a) pressed styles on both; (b) a `saving` state gating the Save button with a spinner
  (the pattern `VoicePlayer.tsx:189` already uses); (c) yield before the encode so the tap-handler
  returns and paints first.
- **Deliberately NOT doing:** rewriting `png.ts` to write into a pre-sized `Uint8Array`. That's the
  real cost driver and it's the correct long-term fix, but it's a rewrite of working, tested encoder
  internals and is out of scope for a UI round. Yielding makes the UI honest; it does not make the
  encode fast. **Flagged, not fixed.**
- **Risk:** medium — this is the only point that touches async control flow. Yielding changes *when*
  the encode runs relative to the save call.
- **Tests:** none press either button or measure encode timing.

### #4 — Remove the useless bottom-right button
- **Where:** JSX `PictureChip.tsx:365-374`, styles `:507-520`
- **What it actually is:** the `⤢` button. It's a redundant single-tap route to `setOpen(true)` — the
  same thing double-tap does. The file's own header (`:6-10`) documents both: *"double-tapping the
  picture (or ⤢) opens the fullscreen viewer."*
- **Fix:** delete the `Pressable` (`:367-369`) and the now-unused `openBtn`/`openIcon` styles.
- **Risk:** **this is the coupling in §0.** Only safe once #2 works. Do not reorder.
- **Tests:** nothing references `openBtn`/`⤢`.

### #5 — X glyph not centred in its circle
- **⚠️ AMBIGUITY — read this.** The report says "the X button in point #4". But #4's button is the
  **bottom-right `⤢`**, which is (a) not an X and (b) a rounded *square* (`borderRadius:10` on 34×34),
  not a circle — and #4 deletes it anyway, which would make #5 moot. The only thing in the picture UI
  that is genuinely an `✕` **in a circle** (`borderRadius:19` on 38×38) is `viewerX`, the fullscreen
  viewer's top-left close button — the same button as #3. **Proceeding on that reading.** If the
  intent was something else, this is the one point to correct me on.
- **Where:** `PictureChip.tsx:535-536`
- **Mechanism:** `viewerXIcon` sets no `lineHeight`/`textAlign`/`textAlignVertical`. The parent
  centres the `Text` *node* correctly, but the glyph's ink sits off-centre *inside* its own line box,
  because that box comes from the font's asymmetric ascent/descent (plus Android `includeFontPadding`).
- **Fix:** `lineHeight: 38` (matching the container's height) + `textAlign`/`textAlignVertical: 'center'`.
  This is not invented — it is exactly the fix already proven in `ui/SafeWebView.tsx:548-549` for the
  same `✕` in the same circular-button pattern. Respects the system-font/plain-text-icon rule.
- **Risk:** none.
- **Tests:** none assert on this style.

### #6 — Back from a post must restore the exact feed position
- **Where:** effect `MainScreen.tsx:1056-1079`, fed by `openPostFromFeed` `:902-905`, centring call
  at `:1069`
- **Mechanism — the good news: nothing is broken; something is *overriding* what already works.**
  The feed is **never unmounted** when a post opens — `MainScreen.tsx:1891-1894` says so explicitly:
  `FeedList` stays mounted under an absolutely-positioned thread overlay *specifically so the native
  scroll offset survives*. So the offset is preserved for free. Then Back fires an effect that calls
  `scrollToIndex({index, viewPosition: 0.5, animated: false})` (`:1069`) — with `requestAnimationFrame`
  + 150ms + 400ms retries — deliberately **re-centring the post you just read** and discarding the
  offset. It's an intentional "return-to-reading" feature (`:893-895`) that directly contradicts the
  requested behaviour.
- **Fix:** delete the effect (`:1056-1079`) and the `lastReadIdRef`/`prevOpenPostRef` bookkeeping that
  only feeds it (`:893-905`), keeping `setOpenPost(item)`. Removing code *is* the fix — the FlatList
  does the right thing the moment nothing overrides it. This also satisfies "under any circumstances
  and changes to the feed": a native offset can't be invalidated by list churn the way an index can.
- **Best-practice note:** the requested behaviour (restore exact offset) is also the more robust one
  here. `FeedList` is virtualized with **no `getItemLayout`** and explicitly variable heights
  (`FeedList.tsx:223-224`), which is why `onScrollToIndexFailed` (`:226-232`) needs an
  estimate-then-retry dance. Index-based centring is inherently unreliable on this list; the native
  offset is the only sound source of truth.
- **Risk:** low, but it **deletes a feature someone deliberately built**. Anyone who wanted
  return-to-reading loses it. That's the explicit request.
- **Tests:** none cover it. **Add a regression test** asserting `scrollToIndex` is never called on Back.

### #7 — Optimistic post: appears → disappears → reappears
- **Where:** placeholder id `AppRuntime.ts:7370-7371`; swap `:7732-7765`; consumer
  `FeedList.tsx:183` (`keyExtractor={item => item.id}`)
- **Mechanism (HYPOTHESIS — principled, not yet proven on device):** *not* a data race. I traced it:
  `discardPlaceholder(:7732)` and `publishOptimistic(:7765)` run in the same synchronous block for a
  plain post (the blob loop `:7749-7751` is empty without inline media), so React batches them into
  **one** commit and the store is never observably empty. The problem is **React key identity**: the
  placeholder's id is `local-${Date.now()}-${random}` and the real event's is its 64-hex hash — two
  different strings. `keyExtractor` is `item.id`, so that single commit *changes the top cell's key*,
  which React treats as unmount-old + mount-new. With `removeClippedSubviews` and no `getItemLayout`,
  the new cell measures from zero height — read as "disappeared, then rendered again".
- **Why I believe it:** the file already solves the *sibling* of this problem. `_ownPostOrder`
  (`:7384`, carried across the swap at `:7736-7739`) exists precisely to preserve the placeholder's
  **sort position** across the id change. There is simply no equivalent for the **render key**.
- **Fix:** carry a stable client-local key across the swap exactly as `sortAt` is carried — thread an
  optional `FeedItem.localKey` through `buildFeed`/`toFeedItem` (`feed/feed.ts:155-204`) and use
  `keyExtractor={item => item.localKey ?? item.id}`. `item.id` stays untouched everywhere else (dedup,
  `sendStatus` keys).
- **Ruled out:** the "honest ✓ Posted" work (`c0b0274`) is orthogonal — `announceOnConfirm`/
  `confirmDelivery` only drive a Toast and never touch the store or item identity.
- **Risk:** medium. Touches the feed's identity model, which is load-bearing.
- **Verification:** jest can't see a remount flash. **This one needs the device.**
- **Tests:** `optimistic.test.ts` only asserts after `await runtime.post(...)` resolves, so it never
  observes the swap — it won't break, and it doesn't cover the flicker either.

### #8 — Not enough whitespace around inline media
- **Where:** `RichText.tsx:417-425` renders segments as one flat sibling list with **no spacing
  wrapper**, so each element's own margin is the entire story. All four have `marginTop` and **no
  `marginBottom`**:

  | Element | File:line | Today |
  |---|---|---|
  | Picture chip | `PictureChip.tsx:466` | `marginTop: 4` (and `frameStage:475` has no internal padding, so text butts flush against the image) |
  | Voice player | `VoicePlayer.tsx:222-230` | `marginTop: space.xs` (4) |
  | Reference/embed | `RefEmbed.tsx:206-219` | `marginTop: 12` |
  | Bare image card | `ImagePlaceholderCard.tsx:124-129` | `marginTop: space.sm` (8) |

- **Mechanism:** gap *above* = whatever thin margin the element declares (4–12px, inconsistent per
  type); gap *below* = **zero**, because nothing contributes a bottom margin and `renderTextChunk`
  (`:390-415`) adds none. Exactly matches the report: crowding is worse *after* the media, and the
  space above is thin too.
- **Fix:** `marginTop` → `marginVertical` on all four, unified on the `space` scale (8 for
  picture/voice/image, 12 stays for embed). Four one-line style changes; no change to `RichText`'s
  rendering logic. This also fixes the *inconsistency* between media types, which is the part the
  report noticed indirectly ("also see best practices for our other in-text things").
- **Risk:** none. Pure style values.
- **Tests:** `RichText.test.tsx:166-193` asserts segment *ordering* only, never spacing. No snapshot
  tests exist anywhere (`toMatchSnapshot` grep: zero hits), so nothing breaks.

---

## §2. Execution order

1. **#8** — isolated style values, zero risk. Lands first, proves the harness.
2. **#5** — one style line.
3. **#1** — pressed state.
4. **#2** — double-tap (needs #1 to be usable).
5. **#4** — remove `⤢`. **Only after #2 verifies.**
6. **#3** — pressed states + yield the encode.
7. **#6** — delete the re-centring effect; add the regression test.
8. **#7** — stable render key. Last: highest risk, needs device verification.

## §3. Verification

- `npx tsc --noEmit` · `npx jest` (baseline to beat: **275 suites / 2969 passing**) · `npm run lint`
  (baseline: **2 pre-existing errors inherited from master**, in `OnboardingScreen.test.tsx` and
  `research/fmd/prototype.test.ts` — not mine, not fixed here; anything beyond those two is mine).
- New tests: #6 (`scrollToIndex` never called on Back) and #7 (feed key stable across the swap).
- **Jest cannot verify #1, #2, #3, #5, or #7's flicker** — they are press machinery, thread timing,
  glyph metrics, and remount behaviour. Those are **device-only**. Do not claim them as verified off
  a green suite; that mistake has already been made once in this workstream (an APK was "verified"
  that didn't contain the JS under test).

## §4. Known gaps, stated plainly

- **#3's encode stays slow.** Yielding stops it freezing the UI; it does not make it fast. The real
  fix is pre-sized `Uint8Array` writes in `png.ts` instead of `Array.push`+spread. Not done here.
- **#5 rests on an interpretation** of an ambiguous report (see the ⚠️ above).
- **#7's mechanism is inferred**, not observed. If a device shows the flicker persisting after the
  key fix, the diagnosis is wrong and the next suspect is the emit/batching path — not more retries.

---

## §5. Outcome — what actually happened

All 8 applied. Two things went differently from the plan; both are improvements, and one is a
warning about my own method.

### #7 got a materially better fix than planned
The plan called for a new `_ownLocalKey` map, a new `FeedItem.localKey` field, and new plumbing
through `buildFeed`/`toFeedItem`. **None of that was needed.** `recordOwnPostOrder`
(`AppRuntime.ts:7393`) is *strictly monotonic* — its own comment promises distinct keys even within
one millisecond — and its value is already carried across the swap onto the real event id
(`:7736-7739`) and already surfaced on the render model as `FeedItem.sortAt`. So a stable key was
already sitting in the data; it just wasn't being used as one. The whole fix is one exported helper:

```ts
export const feedItemKey = (item: FeedItem): string =>
  item.sortAt !== undefined ? `own-${item.sortAt}` : item.id;
```

Zero new state, zero new fields, zero new params. Verified the ordering that makes it sound:
`recordOwnPostOrder(intent.id)` runs at `:7658`, *before* `renderPlaceholder` at `:7659`, so the
placeholder carries the same `sortAt` the real event later inherits.

### Both new tests were mutation-checked, and the first attempt was a false pass
`feedItemKey.test.ts` (5 tests) and `MainScreen.backRestoresScroll.test.tsx` (1 test) were each run
against a deliberately reverted implementation to prove they fail:
- reverting `feedItemKey` to `item.id` → **3 of 5 fail**.
- re-adding the deleted re-centring effect → **the back test fails**.

**The first mutation attempt silently did nothing** — it used `python3`, which isn't installed here,
so the "must fail" run passed against an *unmutated* file and looked like a successful check. It was
caught only by grepping the file to confirm the mutation was actually present. That is the third time
this workstream a green run has meant nothing: `tor --verify-config` as root, the stubbed
`tor-instance-create` name, and now this. **Confirm the mutation landed before believing the result.**

### Still owed — device only
Jest cannot see any of this: pressed states (#1), double-tap timing (#2), thread-blocking and its
spinner (#3), glyph centring (#5), or the remount flicker (#7). The suite being green says the code
compiles and the logic holds; it says **nothing** about whether the picture card feels responsive.
Point #7 in particular rests on an inferred mechanism (§1) — if the flicker survives on hardware, the
key was not the cause, and the next suspect is the emit/batching path, not more retries.

### Not done, deliberately
`png.ts`'s encoder is still slow — `zlibStored` still pushes byte-by-byte and `chunk()` still spreads
a multi-MB buffer into an array literal. #3 now *yields* before that work so the UI can paint a busy
state and stay honest, but the freeze is still there, just announced. The real fix is pre-sized
`Uint8Array` writes, which is an encoder rewrite and not a UI round.
