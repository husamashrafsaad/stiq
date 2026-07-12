# STIQ UI-Freeze Diagnosis — on-device "tap, freeze, then everything fires at once"

**Date:** 2026-07-12
**Build under test:** `stiq-fresh-2b0f12e-arm64.apk` (HEAD `2b0f12e`) — contains **every** July-12 freeze fix
(chunked warm, adaptive emit throttle, batched inserts, shared inbound-drain budget, scroll-park).
**Method:** four parallel code-traced investigations of the exact code in the shipped APK (ingest/verify,
feed-build/render, like+navigation handlers, broad long-task sweep). Costs below are **code-traced
estimates, not on-device measurements** — an on-device long-task trace is the recommended validation step.

---

## 1. TL;DR

The freeze has **two distinct halves**, and the July-12 work only addressed the second one — partially.

1. **"Every like / every page-open is a hassle"** — each *interaction itself* runs heavy **synchronous**
   work on the single JS thread, *before it yields*. User taps deliberately **bypass** the emit throttle
   (`emit(urgent=true)`), so none of the July-12 throttle/park fixes protect them. **These are new
   findings.**
   - A **like tap** fires an **unthrottled full `buildFeed()` rebuild** + an **8000-row reaction
     scan+sort** just to read your current vote → ~tens–100+ ms **per tap**.
   - **Opening a post/thread** runs **two full 3000-row sorted queries + an uncached moderation scan**
     synchronously inside a React `useMemo` — and re-runs on **every background feed update** while the
     thread stays open.
   - **Switching community/account** runs a synchronous **SQLCipher `PRAGMA key` KDF** + an **unchunked
     cold multi-kind warm** (thousands of `JSON.parse` in one macrotask).

2. **"Then all my queued taps flush at once"** — background work monopolizes the JS thread so even a
   *cheap* tap can't start until the burst ends.
   - **Pure-JS schnorr verify on every ingested event** — the native verifier is **built but the flag is
     still OFF** (`config.ts:111`). During cold sync this is a **dense multi-second drip** of 15–100 ms
     ticks that starves touch dispatch.
   - **NEW:** a **blind-RSA token refill** (100 tokens, pure-JS 2048-bit sjcl math, **no yields**) fires
     **right after every post/vote** (wallet < 15) and **on every Tor reconnect** → tens–hundreds of ms
     landing exactly when you're interacting.

**Root mechanism:** the app runs RN's **old architecture** (`newArchEnabled=false`). Touch dispatch shares
the *same* JS message queue as timers, ingest, and rebuilds. Any long synchronous task — or a dense chain
of self-rescheduling `setTimeout(0)` ticks — parks the queued touches until the thread frees, then they all
dispatch together. That is precisely the reported symptom.

**Highest-leverage fixes** (detail in §4): (P0-1) flip `NATIVE_SCHNORR_VERIFY` on; (P0-2) stop the
like/vote path from doing a synchronous full `buildFeed`; (P0-3) make `query()` sort only when ordering is
requested. These three are cheap, low-risk, and hit both halves of the freeze.

---

## 2. Why the July-12 fixes didn't end it

The July-12 round (`9183c91` + `282ec6c`) correctly hardened the **relay-driven, throttled** rebuild path:
chunked warm for the *reactions* bucket, adaptive 250→1000 ms emit throttle, batched DB inserts, a shared
inbound-drain budget, scroll-park. Verified still-correct in this build (see §5). But:

- It **never covered the interaction paths** (like/vote/open-thread/switch), which use **urgent, un-throttled**
  emits and full synchronous rebuilds.
- The **biggest per-event CPU lever it built — native schnorr — was left OFF**, pending an on-device parity
  smoke that was never run.
- It **chunked the SQL warm but not the consuming rebuild** — the scored follow-up pass still rebuilds every
  visible item in one synchronous shot.
- It left a **new** interaction-time stall (blind-RSA refill) untouched because that sweep was scoped to
  ingest/warm/score.

---

## 3. Findings (evidence, cost, confidence)

### Category A — the interaction itself blocks (the "every click is a hassle" half)

**A1. A like/vote tap triggers a full synchronous `buildFeed()` rebuild + an 8000-row scan+sort.**
`App.tsx:2786` `onVote` → `AppRuntime.vote()` (`AppRuntime.ts:7082`). Two synchronous costs before the first
real `await`:
- **Current-vote lookup:** `store.query({kinds:[Kind.Reaction]}).filter(...)` (`AppRuntime.ts:7093-7100`).
  `query()` copies the **entire** kind-7 bucket (up to `REACTION_RETENTION = 8000`, `sqliteStore.ts:51`) into
  a new array **and always sorts it** (`sqliteStore.ts:818`) — *before* the `.filter` narrows it. The
  in-code comment claims the filter reduces the scan, but the expensive copy+sort is already paid.
- **Optimistic render:** `signOptimisticWrite()` → `renderPlaceholder()` (`AppRuntime.ts:6776`) saves the
  placeholder, `bumpKind(Kind.Reaction)` invalidates the feed cache, then calls **`emit()` with
  `urgent=true`** — urgent emits are **never throttled** (`AppRuntime.ts:7294`, `7183-7292`). That runs
  `getSnapshot()` → `_cachedBuildFeed()` → **full `buildFeed()`** synchronously: another full reaction query
  (`feed.ts:285`), full Post query (`feed.ts:298`), full Comment query (`feed.ts:305`), `buildModeratedFeed`'s
  own report/mute-list queries, plus per-post author/score/name/gradient/lock work across the whole feed
  (`feed.ts:316-349`).

  **Net:** ≥5 full array copies+sorts + a full per-post rescan, synchronously, **per like tap** → plausibly
  tens–100+ ms on a mid device. **Signing is NOT the cause** — `Identity.sign()` starts with a genuine
  `await storage.getItem` (`keystore.ts:87`), a real yield, so the T1 "render before sign" pattern *does*
  correctly apply to `vote()`. The cost is the rebuild, not the crypto. **Confidence: High (code-traced).**

**A2. Opening a post/thread runs two full sorted queries + an uncached moderation scan inside React render —
and repeats on every background emit while open.**
`MainScreen.tsx:1171-1174`: `threadNodes = useMemo(() => onGetThread(openPost.id), [openPost, feed])` →
`AppRuntime.getThread()` → `moderatedThread()` → `buildThread()` (`thread.ts:20-64`), which runs
`store.query({kinds:[Kind.Comment]})` **and** `store.query({kinds:[Kind.Post]})` (each a full copy+sort of up
to `TIMELINE_RETENTION = 3000`, `sqliteStore.ts:59`) then filters down to one thread — plus
`moderatorHides()` (`filter.ts:146-151`), which is **uncached** (unlike `getSnapshot()`'s version-cached
`cachedOverlay()`) and re-queries kind-1984 reports + mute lists on **every call**. All synchronous in the
`useMemo` body on the opening tap, with **no `InteractionManager` deferral** — even though the
notifications-open path was already fixed exactly this way (`MainScreen.tsx:684-691`). Because `feed` is a
dependency, it **re-runs on every relay emit while you read the thread**. **Confidence: High.**

**A3. Switching community/account blocks on a synchronous KDF + an unchunked cold warm.**
- `op.open({name, encryptionKey})` (`sqliteFactory.ts:39-45,111`) is a **synchronous** JSI call performing
  the SQLCipher `PRAGMA key` KDF — blocks the JS thread for the KDF duration on every switch. (This is the
  path memory notes as "I5 dropped"; still present.)
- `activateWorkspace()` (`AppRuntime.ts:5607-5648`) then calls an **urgent** `emit()` against a store with
  **zero warm buckets**, so `buildFeed` cold-warms Post/Comment/Report/MuteList via the **un-chunked**
  `warmKind()` (`sqliteStore.ts:254-261`) — a single synchronous `SELECT` + `JSON.parse` of up to 3000 rows
  **per kind**, in one macrotask. The chunked/yielding warm (`warmKindChunked`, `sqliteStore.ts:282-306`) is
  only wired for the *reactions* bucket, never for a switch. **Confidence: High.**

### Category B — background work starves the thread (the "then all flush at once" half)

**B1. Pure-JS schnorr verify on every ingested event — the native verifier is built but OFF.**
`config.ts:111` `NATIVE_SCHNORR_VERIFY = false` → `createEventVerifier()` (`nativeVerify.ts:53-60`) falls
through to nostr-tools' **pure-JS `verifyEvent`**, wired at `App.tsx:2098`. The module's own comment calls
this "the per-tick cost floor" at "several ms per event" (~3–8 ms). During a cold-sync burst of hundreds of
events, the batched/budgeted drain turns this into a **dense multi-second drip** of 15–100 ms ticks
(`drainInboundQueue`, `RelayClient.ts:1141-1181`), each a self-rescheduling `setTimeout(0)`; on the old-arch
bridge that chain **starves touch dispatch** for the burst's duration. **Confidence: High (flag read from
source); mechanism High, exact ms not measured.**

**B2. NEW — blind-RSA token refill blocks right when you interact.**
`drawExchange.ts:227-232` `prepareSession` loops `count` times with `await blindRsa.blind(...)`, resolving
via microtask (**no macrotask yield**). `count = DRAW_BATCH = 100` (`AppRuntime.ts:1772`) for posting tokens
/ `READ_DRAW_BATCH = 25` (`AppRuntime.ts:1849`). Each iteration **re-imports the issuer key from scratch**
(`blindrsaReal.ts:27-49` → `webcryptoShim.ts:338`) and runs a **pure-JS 2048-bit sjcl modular inverse +
modpow** (`@cloudflare/blindrsa-ts` → `sjcl`). Cadence is **interaction-time**: `maybeRefillWallet()`
(`AppRuntime.ts:1746-1764`) fires **after every successful spend** (post/comment/vote) when the wallet drops
below `LOW_WATER_REFILL_THRESHOLD = 15`, and **on every relay reconnect** (`onRelayConnected`,
`AppRuntime.ts:6969`) — and Tor churns circuits during active use. 100 × (redundant DER import + bignum
inverse) in pure JS on Hermes is plausibly **tens–hundreds of ms** landing mid-session. **Confidence: High
(new, well-evidenced).**

**B3. The scored follow-up pass rebuilds every visible item in one synchronous shot.**
`scheduleScorePass()` (`AppRuntime.ts:3105-3126`) correctly chunk-warms the reaction bucket, but on
completion it flips `_feedScored = true`, drops `_feedCache`, and calls one synchronous `emit()`. The
per-item cache key includes `${skipScores ? '|ns' : ''}` (`feed.ts:340`), so the flip **misses every item's
cache**, forcing `toFeedItem()` (regex content scan, name decode, image/voice meta, tag scans) to re-run for
**every** post in one uninterrupted block — ~hundreds of ms to ~1 s on an aged community. The SQL warm was
chunked; the **consuming rebuild was not**. **Confidence: High.**

**B4. The shared inbound budget throttles *between* ticks, not *within* one.**
`drainInboundQueue` checks `sharedInboundBudget.remaining()` per event but only calls `.charge()` **once at
tick end** (`RelayClient.ts:1147-1169`), and `processed===0` force-passes the first event past both budget
and byte-cap. So a single tick can still run up to `inboundBatchSize = 4` full-cost events (verify + parse +
INSERT) ≈ 15–35 ms (30–100 ms with large media) before the budget "notices." A real gap vs. the code's
stated invariant, and the worst-case per-tick stall. **Confidence: High.**

### Category C — amplifiers (cheap to fix, multiply everything above)

- **C1. `query()` always sorts** (`sqliteStore.ts:818`) even when the caller discards order (e.g. the vote
  lookup, the `reactionsByPost` bucketing). Every full-bucket query pays an O(n log n) sort it often doesn't
  need. **High.**
- **C2. Outbox snapshot allocations defeat `React.memo` on every emit.** `sendStatusSnapshot()` /
  `outbox.statuses()/reasons()/queuedOfflineIds()` allocate fresh `Map`/`Set` unconditionally
  (`AppRuntime.ts:6810-6814`, `outbox.ts:187-212`); `FeedList` `renderItem` depends on them
  (`FeedList.tsx:96-133`), so its identity changes every emit and re-renders every mounted cell — even on
  feed-unrelated emits (a DM, a read-state flip). **Bounded** by virtualization (`windowSize:7`,
  `initialNumToRender:5`) to ~15–30 cells, so not catastrophic, but it silently defeats the `_itemCache`
  memoization. **Medium.**
- **C3. Redundant sorts in the build path** — `buildModeratedFeed` sorts Post/Article/Poll/Voice, `buildFeed`
  re-queries+sorts `Post`, `filterFeed` sorts again — three O(n log n) passes over the same data per build.
  **Low-Medium.**

---

## 4. Prioritized remediation plan

Ordered by (impact ÷ effort). Effort/risk are relative. Nothing here changes the wire protocol or storage
format; all are client-only.

### P0 — cheap, high-impact, low-risk (do first)

| # | Fix | Files | Effort | Risk |
|---|-----|-------|--------|------|
| **P0-1** | **Flip `NATIVE_SCHNORR_VERIFY` on** after a one-run on-device accept/reject parity smoke vs `verifyEvent`. Kills B1 — the dominant background drip; ingest CPU/event drops ~5–10×. Already built (`StiqSchnorrModule.kt`, fail-closed JS fallback). | `config.ts:111` (+ parity smoke) | XS | Low (fail-closed fallback exists; parity smoke gates it) |
| **P0-2** | **Decouple the like/vote optimistic UI from a full synchronous `buildFeed`.** Render the arrow-highlight from a **cheap patched snapshot** (flip the one post's reaction count in place) and **defer the full rebuild** to a microtask / `InteractionManager.runAfterInteractions`. Also give `vote()`'s current-vote lookup a **target-indexed** path instead of copy+sort of 8000 rows. Kills A1. | `AppRuntime.ts:7082-7108`, `6776-6781`, `feed.ts` | M | Med (touches the hot optimistic path — needs the existing vote/retract tests + a device pass) |
| **P0-3** | **Make `SqliteEventStore.query()` sort only when ordering is requested** (e.g. sort only if `q.limit != null` or an explicit `q.ordered`). Removes the unconditional O(n log n) from every full-bucket read. Amplifier for A1/A2/A3/B3. | `sqliteStore.ts:818` | S | Low-Med (audit callers that rely on DESC order; most that need it pass `limit`) |

### P1 — larger wins, moderate effort

| # | Fix | Files | Effort | Risk |
|---|-----|-------|--------|------|
| **P1-1** | **Defer thread-open like the notifications path.** Open the overlay first (cheap `setOpenPost`), compute `threadNodes` via `InteractionManager.runAfterInteractions`; **cache `moderatorHides()`** version-keyed on kind-1984/10000 (mirror `cachedOverlay()`); **drop `feed` from the `threadNodes` deps** in favor of a per-root comment-version key so background churn doesn't rebuild the open thread. Kills A2. | `MainScreen.tsx:1171-1174`, `AppRuntime.ts:3148-3152,3527-3531`, `thread.ts`, `filter.ts:146-151` | M | Med |
| **P1-2** | **Fix the blind-RSA refill.** (a) Hoist `importKey` out of the loop (import once, blind N times); (b) yield a macrotask every few tokens in `prepareSession` (same pattern as `dm.ts:390`, `identity.ts:168`); optionally (c) shrink/spread the refill (smaller batch, idle-time top-up). Kills B2. | `drawExchange.ts:227-232`, `blindrsaReal.ts:27-49` | S-M | Low (pure perf; token output identical) |
| **P1-3** | **Chunk the community-switch cold warm** — generalize `warmKindChunked` to all `PREWARM_KINDS` and run it (yielding) after `swapActiveStore()` before the first `emit()`; **consider deferring `op.open`'s KDF** off the tap (guarded against the switch/wipe race noted in memory). Kills A3. | `AppRuntime.ts:5607-5648`, `sqliteStore.ts:282-306`, `sqliteFactory.ts` | M | Med (the op.open-defer carries the known wipe-race caveat — do the warm-chunk part first) |
| **P1-4** | **Chunk the scored rebuild** — batch N `toFeedItem()` per macrotask (same `setTimeout(0)` yield as `warmKindChunked`) instead of flipping `_feedScored` and rebuilding every item at once. Kills B3. | `AppRuntime.ts:3105-3126`, `feed.ts:316-349` | M | Low-Med |

### P2 — hygiene / robustness (schedule after P0–P1)

| # | Fix | Files | Effort | Risk |
|---|-----|-------|--------|------|
| **P2-1** | **Charge the inbound budget incrementally inside the drain loop** so a tick self-terminates mid-batch once its own cost exhausts the pool (B4). | `RelayClient.ts:1147-1169` | S | Low |
| **P2-2** | **Version-cache the outbox snapshots** (`statuses/reasons/queuedOfflineIds`) keyed on an outbox mutation counter, and give `PostCard.moderator` a stable per-item object — restores `React.memo` (C2). | `AppRuntime.ts:6810-6814`, `outbox.ts:187-212`, `FeedList.tsx` | S | Low |
| **P2-3** | **De-duplicate the redundant build-path sorts** (C3). | `feed.ts`, `filter.ts` | S | Low |
| **P2-4** | **Add a dev long-task watchdog** (S4 from prior round) — log any JS task > N ms with a marker, so the next device pass names the offender instead of re-theorizing. | dev-only | S | none |

---

## 5. Ruled out / confirmed healthy (don't re-investigate)

- **Emit throttle** (`AppRuntime.ts:7183-7292`): correct. Widens to 1000 ms while `relaySyncing()`, **reverts
  to 250 ms after 60 s** (elapsed re-evaluated per call, not latched), scroll-park + background-park both
  coalesce with self-expiring backstops. User emits correctly bypass it.
- **FlatList virtualization**: `data` capped to `feedLimit` (25 + 25/load-more), `windowSize:7`,
  `initialNumToRender:5` — render churn bounded to tens of cells even on a 3000-post community. Not a
  tap-freeze source.
- **`warmKindChunked`** genuinely yields every 500 rows (real macrotasks, test-covered) — but it's only wired
  for the *reactions* bucket (see A3/B3 for the gap).
- **Signing (`finalizeEvent`)** is **not** a hotspot — it runs after a real SecureStorage `await`.
- **PIN KDF** is native (`StiqKdfModule`); the only pure-JS scrypt/pbkdf2 left is one-time migration/test
  fallback — not a runtime cost.
- **`arrangeFeed`/`sortFeed`** is properly `useMemo`'d; per-event double-spend/author caches are memoized
  (`_spentCache` WeakMap, identity `_cache`) so crypto is paid once per event, not per rebuild.
- **MirrorSet**: `MAX_MIRRORS=1` (dark), org-config-only secondary — not a current contention multiplier.
- **Intervals**: only two `setInterval` in `client/src` — MirrorSet reconcile (5 min) and the voice-recording
  clock (1 s, single `setState`, on-screen only). No hidden beacon/presence/poll ticker.

---

## 6. Recommended validation

1. **Instrument first (P2-4)** — a temporary long-task watchdog (`global.nativeLoggingHook` works in release;
   metro drops `console.*`). Confirms *which* of A1/A2/A3/B1/B2/B3 dominates on *your* device + community size
   before committing to the bigger P1 refactors.
2. **Land P0-1/P0-2/P0-3** (cheap, high-leverage), rebuild the arm64 APK, and re-run the like-spam + page-open
   test on the same aged community.
3. **If still felt**, proceed to P1-1…P1-4 guided by the watchdog markers.

Suggested implementation protocol (per prior rounds): **one agent per fix, Sonnet @ ≤high effort, ≤2
concurrent, step approval + report-back**, gated on `tsc --noEmit` clean + full jest before any commit.
