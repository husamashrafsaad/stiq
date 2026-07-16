# STIQ UI-freeze double-check — 2026-07-12

Personal (non-agent) re-audit of the intermittent UI-unresponsiveness problem, performed after the
three fixes shipped in `9183c91` (chunked warm + adaptive emit throttle + native schnorr dark).
Every claim below was verified by reading the current master code directly. Three sets:
**(1)** where the problem can't be, **(2)** where investigation is required, **(3)** where
improvements can be made — followed by token-efficient implementation plans for sets 2 and 3.

Hot paths read end-to-end for this audit: ingest (`client/src/nostr/RelayClient.ts:1092-1347`),
emit throttling (`client/src/app/AppRuntime.ts:7104-7186`), the optimistic write chain (`post()`
6805, `signOptimisticWrite` 6952, `vote` 7017, `comment` 7060), the warm path
(`client/src/nostr/sqliteStore.ts:249-301`), the DM decrypt cache, PoW, and the composer
(`client/src/feed/components/ComposerScreen.tsx`).

---

## Set 1 — Where the problem CAN'T be (verified, with evidence)

1. **Networking/Tor blocking the JS thread.** All socket I/O is native; JS only receives parsed
   frames. Writes never await the wire: `publishOptimistic` (`AppRuntime.ts:2419`) saves + emits
   *before* `deliver()`, which is fire-and-forget and never throws.
2. **Unthrottled inbound floods.** Production batches inbound frames at 4 events/macrotask with a
   time-slice cap (`App.tsx:2065`, `RelayClient.ts:1112-1135`). Hundreds of WebSocket frames
   cannot monopolize a tick.
3. **Re-verifying duplicate events.** Dedupe happens *before* the schnorr verify
   (`RelayClient.ts:1319-1325`) — reconnect replays and echoes of our own posts cost ~zero CPU.
4. **DM decrypt storms.** Decrypts are cached (positive `decryptedWraps` + a *persisted* negative
   cache), chunked with yields, and coalesced to one `refreshInbox` per 250ms
   (`AppRuntime.ts:752-767, 5255-5261`). Init explicitly does not block on historical decrypt
   (line 1284).
5. **PoW mining.** Native `StiqPow` when present, chunked-yield JS fallback
   (`client/src/dm/nip13.ts:114,143`).
6. **PIN KDF.** Native PBKDF2 since `b639991`; and while locked, `getSnapshot` returns a cheap
   idle snapshot that never touches the store (`AppRuntime.ts:2856-2860`).
7. **The optimistic chain being broken** ("nothing appears until reload"). Proven working
   on-device with an instrumented trace (`OPTIMISTIC_UI_HANDOFF.md`) — that saga was a stale APK +
   Metro hijack, not code.
8. **Snapshot recomputation storms.** `getSnapshot` is version-cached at every heavy field
   (overlay, channels, group summaries), and backgrounded emits park entirely
   (`AppRuntime.ts:7157-7178`).
9. **The empty-wallet stall for top-level posts, comments, and votes.** Already fixed: all three
   render a durable placeholder *before* the seconds-long blind draw+sign (`post()` 6809-6839,
   `signOptimisticWrite` at 7042/7067), with the composer capped by `PUBLISH_CEILING_MS`
   (`ComposerScreen.tsx:108-121`).

---

## Set 2 — Where investigation IS required (ranked)

- **I1. Do the shipped fixes actually kill the freeze on-device?** The chunked warm + adaptive
  throttle are code-verified but their on-device timing is untested. Zero-token check: run the new
  APK for a day. Cheap augmentation: a dev-only JS long-task watchdog that logs any >250ms tick
  with a marker, so if a freeze survives we get its name instead of re-theorizing.
- **I2. Native schnorr parity smoke.** Every verify is still 3-8ms pure-JS. The native module
  (`StiqSchnorrModule.kt`, flag `NATIVE_SCHNORR_VERIFY` at `config.ts:111`, ships OFF) needs one
  on-device accept/reject parity run before flipping. The single biggest remaining per-event CPU
  win.
- **I3. Stacked MirrorSet drains.** Each `RelayClient` paces itself (4/tick), but the primary +
  mirror secondaries each have their *own* drain loop (`MirrorSet.ts:297,652`). N clients draining
  concurrently ≈ N × 12-32ms per tick round-robin. Needs a quick count of how many clients are
  live mid-sync and whether a shared/global time budget is warranted.
- **I4. `buildFeed` wall time on an aged community.** O(total-cache) per rebuild (~30-120ms
  estimated, scales with community age). At the new 1Hz sync cadence it's bounded, but a single
  120ms+ rebuild still eats a tap landing in the same frame. Needs one measurement on a big store;
  only then decide if incremental maintenance is worth it.
- **I5. Community-switch cost.** `swapActiveStore` opens a per-community SQLCipher DB; if
  op-sqlite's open + `PRAGMA key` runs synchronously on the JS thread, every switch blocks for the
  cipher setup. Snapshot freezing during switch (`getSnapshot:2847`) keeps the UI *consistent* but
  not necessarily *responsive*.
- **I6. Large media events in the ingest batch.** A picture post is a ≤200KB base64 event;
  `JSON.parse` + insert + index of 4 of them in one tick could still be a 30-60ms tick. Cheap to
  quantify; the fix (kind-aware batch cost) is trivial if confirmed.

---

## Set 3 — Where improvements can be made

### More optimistic UI while relay work happens in the background

- **M1. Close the last two sign-before-render gaps.** `setPinnedComment`
  (`AppRuntime.ts:7046-7052`) and `promoteChannelPost` (7000-7002) still
  `await feedSigner.sign(...)` before rendering — the only remaining writes where an empty wallet
  makes the UI wait on a Tor token draw. Route both through the existing `signOptimisticWrite`
  (6952).
- **M2. Low-water wallet refill.** Drawing is proactive only on connect/foreground (`feedSigner`
  doc, 1680-1685). Add a threshold refill (e.g. wallet < 15 after any spend → background
  `drawTokens`), and the on-demand stall — the *only* reason the composer spinner and its 20s
  ceiling exist — becomes practically unreachable.
- **M3. Flip `NATIVE_SCHNORR_VERIFY`** once I2 passes: ingest CPU per event drops ~5-10×, which
  directly shrinks the sync window during which the UI is under pressure at all.
- **M7. Make the background sync legible.** `relaySyncing` is already tracked; surface it as a
  subtle "Syncing…" pill (counts exist in `syncStats.ts`), and distinguish the outbox's
  "queued — connecting" from "sending". Perceived responsiveness is part of optimism: the 1Hz feed
  cadence should read as deliberate, not laggy.

### Other high-value improvements

- **M4. Add `CREATE INDEX idx_events_kind ON events(kind)`.** The chunked warm paginates on
  `WHERE kind=? AND rowid>? ORDER BY rowid` but the only index is `(kind, created_at DESC)`
  (`sqliteStore.ts:196`) — each chunk re-sorts or scans. A plain `(kind)` index is rowid-ordered
  within kind, making every chunk a pure index seek. Closes the known residual.
- **M5. Scroll-aware deferred emits.** Park `emitDeferred` while a list drag is in progress
  (FlatList `onScrollBeginDrag/EndDrag` → `runtime.setScrolling(bool)`, same pattern as
  `setAppBackgrounded` at 7157) and flush once on release — no mid-gesture whole-tree re-renders,
  no list jumps.
- **M6. Transactional drain batches.** Each ingested event is one synchronous native `INSERT`
  (`saveNew`, `sqliteStore.ts:679`). Wrapping each drain tick's ≤4 inserts in one `BEGIN/COMMIT`
  cuts native round-trips and fsyncs during sync bursts.
- **M8 (large, optional). Sliced snapshot subscriptions.** Today every emit re-renders the whole
  tree from one `AppSnapshot` (comment at `AppRuntime.ts:7106-7112`). Splitting into per-screen
  slices with `useSyncExternalStore` selectors is the structural fix — flagged as an
  architecture-scale project, not a quick win.

---

## Token-efficient ground rules (both plans)

Per the standing protocol: **Sonnet agents at effort ≤ high, one agent at a time, report-messages
only** (findings + verdicts, no raw dumps).

- Every agent gets the exact file:line anchors from this document in its prompt so it never
  explores.
- Read-only work → the cheaper **Explore** agent type; code changes → **general-purpose**.
- Targeted jest per item (`npx jest <file> --silent`); one full `tsc` + jest gate at the end of a
  wave, not per item.
- One APK build at the end, not per item.
- All work in the main checkout (worktrees lack `client/node_modules`).
- Device checks are done by the user with a short checklist + a single adb logcat filter
  (ship-over-verification preference).

## Implementation plan — Set 2 (investigation)

| Step | What | Who | Why this shape is cheap |
|---|---|---|---|
| S1 | **I1 field check**: use the new APK normally for a day | **User** (0 tokens) | The freeze was intermittent; only real usage answers it |
| S2 | **I2 parity smoke**: agent writes a tiny dev-only harness — on app boot (debug, flag forced on) verify 200 stored events with both verifiers, log a single `PARITY OK/FAIL n=200` line; user installs + sends the one logcat line | general-purpose Sonnet, high | The harness is ~30 lines; the device loop is the user's, not an agent's. Pass → M3 flips the flag same session |
| S3 | **I3 + I5 + I6 static audit** (one combined agent): count live RelayClients mid-sync from `MirrorSet.ts` wiring; determine from op-sqlite docs/usage whether open+`PRAGMA key` is JS-sync; compute worst-case tick for 4×200KB media events | Explore Sonnet, medium | All three are read-only questions in already-anchored files; one agent, one report, verdict per question |
| S4 | **I4 + watchdog**: agent adds a dev-only `__DEV__` long-task logger (wrap `emit`/`_cachedBuildFeed` with `Date.now()` deltas, log >100ms with the phase name) — simultaneously measures buildFeed on the real DB and arms us for any surviving freeze | general-purpose Sonnet, high | One instrument answers two questions on real data; no synthetic benchmarks |
| Gate | `npm run typecheck` + full jest once; single debug APK | main session | — |

**Decision rules baked in:** I3 only escalates to a shared drain budget if S3 counts ≥3 concurrent
clients; I4 only escalates to incremental feed maintenance if device logs show rebuilds >100ms;
otherwise both close as "bounded, no action".

## Implementation plan — Set 3 (improvements)

Ordered so each wave is independently shippable; M8 deliberately excluded (needs its own design
round).

| Step | What | Who | Technical sketch |
|---|---|---|---|
| T1 | **M1 + M2** (one agent — same subsystem) | general-purpose Sonnet, high | M1: refactor `setPinnedComment:7050` and `promoteChannelPost:7000` to `signOptimisticWrite(unsigned, () => this.feedSigner.sign(unsigned))`; `promoteChannelPost` needs the feed-event template built unsigned first (mirror `post()`'s template split). M2: in the `feedSigner` wrapper (1699) and after each successful spend, if `wallet.count() < 15` fire `void drawTokensNow()` (guard: one in-flight refill flag). Tests: extend `optimistic.test.ts` + the existing exhaustion tests at `AppRuntime.test.ts:1731-1878` |
| T2 | **M4 + M6** (one agent — both in `sqliteStore.ts`) | general-purpose Sonnet, high | M4: add `CREATE INDEX IF NOT EXISTS idx_events_kind ON events(kind);` beside line 196 (idempotent, no migration needed). M6: add `saveNewBatch(events[])` wrapping inserts in `BEGIN IMMEDIATE/COMMIT` with per-event index/bump preserved; call it from `drainInboundQueue`'s tick (collect stored events, flush once). Tests: `sqliteStore.test.ts` + `sqliteStore.warmChunked.test.ts` |
| T3 | **M5 scroll-park** | general-purpose Sonnet, high | `AppRuntime.setScrolling(bool)` + `_emitPendingWhileScrolling`, exactly mirroring the backgrounded-park pattern (7157-7163, ~15 lines); wire FlatList `onScrollBeginDrag`/`onMomentumScrollEnd` in the feed screen. Tests: extend `emitThrottle.test.ts` |
| T4 | **M7 sync affordance** | general-purpose Sonnet, high | Expose `syncing: boolean` (+ optional count from `syncStats`) on `AppSnapshot`; small pill component near the feed header; split outbox render state 'sending' vs 'queued' where `result.offline` marked it (`AppRuntime.ts:2506-2518` already distinguishes them — render-only change) |
| T5 | **M3 flag flip** — only after S2 reports parity | main session directly (1-line edit to `config.ts:111`) | Zero agent cost |
| Gate | One combined review agent on the full diff, then `tsc` + full jest + one release APK | feature-dev:code-reviewer Sonnet, high | One review over all waves instead of per-item reviews |

**Estimated shape:** Set 2 ≈ 2 agents + user device time; Set 3 ≈ 4 sequential agents + 1
reviewer. Everything stays dark-safe (M3 is the only behavior flip and it's gated on the parity
smoke).
