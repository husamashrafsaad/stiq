# HANDOFF — Arti hardening + instant refresh, session 2 (2026-07-27)

Private doc. Top-level `*.md` are denied from the public export by `'^[^/]+\.md$'` in
`scripts/export-public.ps1` — verified this session.

Worktree `D:\w\bbperf`, branch `master` (a worktree of `D:\stiq`). **NOTHING IS COMMITTED.**
User standing order: commit + push when there is a functional APK, **never merge to master**.

---

## 0. STATE IN ONE PARAGRAPH

The Arti (pure-Rust Tor) backend works: it bootstraps, carries traffic, reaches the relay onion, and
now restarts cleanly. Four *separate* bugs that each looked like "bridges are broken on Arti" were
found and fixed; none of them was an Arti bug. One **blocker remains open**: a JS infinite render
loop that pegs the JS thread at 100% CPU forever. Do not commit until that is fixed and verified.

---

## 1. THE ONE OPEN BLOCKER — read this first

**`mqt_js` wedges at 100% CPU, RES climbing past 1GB, permanently. UI undrivable.**
Measured on the vc9 release APK: `mqt_js` 100%, 2m40s CPU, RES 570M→591M.

Root-caused (independently, twice). The loop:

* `MainScreen.tsx` (~1002-1006) effect deps `[tab, feed.items, onMarkFeedSeen]`
* `App.tsx` (~3931-3945) passes `onMarkFeedSeen` as an **inline arrow** calling `setSnapshot(r.getSnapshot())`
* `AppShell.tsx` (~603) passes it through; neither component memoised
* `getSnapshot()` returns a **new object every call** (`AppRuntime.ts:5546` memoises only while `switching`)

⇒ effect → new snapshot → App re-render → new arrow identity → deps changed → effect. Forever.

It is the **default resting state**, not an edge case: gate is
`tab === 'feed' && feed.items.length > 0 && scrollY <= 240` (`MainScreen.tsx:922`).
It is **silent in release**: React's `nestedPassiveUpdateCount` guard is dev-renderer only
(8× in `ReactNativeRenderer-dev.js`, **0×** in `-prod.js`).

**Fix:** `useCallback(…, [])` on `onMarkFeedSeen` + drop it from the effect deps (use a ref).
**Second defect, same pass:** `App.tsx:3944`'s direct `setSnapshot` cannot clear
`pendingNonUrgentSnapshot` (closure-scoped in the effect at ~3066), so a queued deferred flush lands
a STALE snapshot over a newer one (pill tap → count clears → count returns). The urgent path at
~3082 also leaves `nonUrgentFlushQueued = true` uncancelled. `useRuntimeSlice.ts:106-109` already
does both correctly — **port those guards down into App.tsx**.

⚠ **Any regression test MUST use an INLINE callback.** All six cases in
`MainScreen.newPostsPill.test.tsx` pass a stable `jest.fn()`, which is precisely why they missed it.

An agent is on this now. Previous attempt died on an API 529 with partial edits possibly in the tree
— `git diff -- client/src/app client/App.tsx` before assuming a clean slate.

---

## 2. THE BRIDGE STORY — four independent bugs, none of them Arti's

This is the most important thing to carry forward, because it was misdiagnosed repeatedly.

**Arti's PT integration is CORRECT and proven on device:**
```
tor_ptmgr::ipc::sealed: Launching pluggable transport at …/lib/arm64/libSnowflake.so
tor_ptmgr::ipc::sealed: Transport 'snowflake' uses method PtClientMethod { kind: V5, endpoint: 127.0.0.1:35085 }
tor_ptmgr: Successfully launched PT for snowflake at PtClientMethod { … }
tor_chanmgr::factory: Attempting to open a new channel to [192.0.2.4:80 via snowflake $8838…]
```
The 2026-07-11 NO-GO's top blocker (Android W^X / exec-from-app-storage) is **empirically dead**.

The four real bugs:

1. **All bundled obfs4 bridges dead.** 8/8 unreachable; 16/16 more sampled across the 7700-line
   scriptzteam list also unreachable. **24/24**, `EHOSTUNREACH` in ~4ms (ICMP rejection = filtering,
   not downtime) — while clearnet returned 200 and direct Tor connected in 1.4s on the same device
   at the same moment. **This network permits direct Tor but blocks published bridge endpoints.**
   FIXED: list refreshed from Tor's own moat `builtin` endpoint (11 verified lines).
2. **Snowflake `fronts=` stale** — pointed at `www.cdn77.com,www.phpmyadmin.net`; Tor moved to
   `app.datapacket.com,www.datapacket.com` (Bugs 41574 → 41609, Oct 2025). STUN list also wrong.
   FIXED.
3. **`bridgeFetch.ts` could not parse moat responses** — assumed `settings` was a flat object; rdsys
   declares it an **array**. The test fixture encoded the same wrong assumption. This meant the app's
   only route to *unenumerated* bridges returned nothing. FIXED, + transport-`type` filtering added
   (it was concatenating across entries, so obfs4 could return snowflake lines).
4. **False `connected`** — see §3.

⚠ **STILL OPEN — needs a human decision.** The real answer for a censored community is a **private**
bridge. **Do NOT co-locate one with the relay:** a bridge advertises its IP, the relay onion exists
to hide its IP; running both on one host hands every user an IP that also hosts the hidden service.
Wants a separate host, or an explicit accept-the-risk decision.

---

## 3. FIXED THIS SESSION (all device-verified unless noted)

### 3.1 The state-lock leak — keystone fix
Every 2nd `startTor` in a process failed forever: `operation not implemented: Error setting up the
guard manager` (GuardMgr maps a missed lock to `NoLock` → `NotImplemented`).

**Root cause: dropping a `TorClient` does NOT abort the tokio tasks arti spawned from it.** dirmgr /
chanmgr keep retrying on their own tasks, each holding an `Arc` of the state manager, so
`state/state.lock` stays held. Against unreachable bridges those loops are unbounded.
`wait_for_stop()` is **not** a reliable release signal despite its doc comment — measured resolving
in **845ms** on a stop whose lock was still held **30s** later.

⚠ **Retrying harder does not work, and this was measured:** 32 attempts (8s) failed; 120 attempts
(30s) failed identically. Do not "fix" a future recurrence by raising the retry count.

**FIX:** the tokio runtime is now owned **per daemon lifecycle** (`rt_slot()` in `lib.rs`) instead of
a process-wide `OnceLock`, and `arti_stop` calls `Runtime::shutdown_timeout`, which *aborts* tasks.
The failed-start path does the same (a failed rung still spawned tasks). Verified: 3 restarts
including the previously-fatal direct→bridges-with-live-socket case, **0 lock errors**.

### 3.2 False `connected` — the ladder now escalates
Arti emitted `connected 100%` **12ms after** `tor_circmgr: No usable guards`. Bootstrap reaching
100% only means *the directory is usable*, which a **cached consensus** satisfies with zero working
channels. `connectTransport()` in `App.tsx` accepted that as rung success, so the ladder parked on a
dead rung and never reached its own moat-fetched-bridges fallback.

**FIX:** post-bootstrap reachability probe before emitting `connected`, with error-kind
discrimination — no-circuit-possible (`TorAccessFailed`, `NoPath`, `TorDirectoryUnusable`,
`DirectoryExpired`, …) fails the rung with new code `ERR_NO_CIRCUIT = -7`; service-unreachable
(`OnionService*`, `Remote*`, …) keeps it, because those errors could only be *discovered over a
working circuit*. `#[non_exhaustive]` fallback deliberately biased to keep-the-rung.

Device-verified:
```
10:08:46 start: transport=obfs4 bridges=8
10:08:48 bootstrapping 99% Checking relay reachability
10:08:48 error: reachability probe failed after 10.3ms (TorAccessFailed) — no usable path; escalating
10:08:50 start: transport=snowflake bridges=2      ← LADDER ESCALATED
```
The `bootstrapping 99%` line is **load-bearing**: `TorManager.armTimeout` only re-arms on a percent
*increase*, so it buys the probe a fresh JS deadline.

⚠ Costs **12–18s** on a successful connect (user waits at 99%).
⚠ On a **cold** directory cache a dead rung never reaches the probe — `bootstrap()` itself never
returns (no Rust-side bound). Pre-existing.
⚠ **Needs one TS change to cover PUBLIC communities** — see §5.

### 3.3 ~90s post-Tor-restart staleness (the literal "I must pull to refresh" bug)
`App.tsx`'s Tor-`connected` branch was the **only one of four** `startRelay()` callers that didn't
reset `relayFailureStreak`, so a fresh Tor connect inherited a backoff floor earned by relay dials
that failed during the outage that had just ended (up to 60s). Tor up, feed stale, nothing retrying.
**FIXED** (`relayFailureStreak = 0;` before `startRelay()`).

### 3.4 Other fixes
* **Onion PoW** (`hs-pow-full`): relay runs `HiddenServicePoWDefensesEnabled 1` / QueueRate 250 /
  QueueBurst 2500 (confirmed live). prop327 **deprioritises rather than rejects**, which is why the
  gap was invisible. Safety confirmed by source: `hashx` avoids dynasmrt's stock assembler ("will
  panic if it can't make its memory region executable… a no-go for us, since there is a fallback"),
  and `tor-hscrypto` uses `RuntimeOption::TryCompile` → falls back to a pure-Rust **interpreter**. A
  W^X-restricted device gets slower PoW, not breakage. Nothing requests `CompileOnly`.
* **16 KB ELF alignment** — verified by parsing program headers on all 8 staged binaries, every LOAD
  segment `0x4000`.
* **Arti `tracing` → logcat.** Arti instruments with `tracing`, NOT `log`; `android_logger` only sees
  `log`. Before this, a full capture during a failing bridge connect was 120 lines, **all ours**.
  Added `tracing = { features = ["log"] }`. ⚠ Ship at **INFO** — arti DEBUG dumps full bridge lines
  and guard identities into logcat.
* **Privacy leak fixed:** `{e}` on an arti error is *arti's* Display; `tor-hsclient` variants include
  `"tried hsdir {hsdir}"` and `"Failed to establish rendezvous point at {rend_pt}"` — circuit relay
  identities into logcat **and the UI**. Now `describe_arti_error()` = `e.kind()` +
  `safelog::sensitive(e)` (redacted-by-default; verified `unsafe_logging_enabled()` defaults false
  and nothing calls `disable_safe_logging()`). Swept crate-wide — including `socks.rs`'s
  per-connection log, which used positional `{}` and would have been missed by a `{e}` text search.
* **`arti_stop` worst case 8s → ~5s** — three serial budgets replaced by one shared 3s graceful
  deadline via `timeout_at`, + 2s hard abort.
* **armv7 `.so` was STALE** — byte-identical to a pre-fix build; an arm64-only build would have
  shipped two different daemons under one version. Both ABIs now rebuilt (arm64 5,941,576 /
  armv7 4,150,976). `SIZE_REPORT.md` regenerated.
* **`foregroundLock` wait restored 10s** (I had wrongly accepted a 2s cut; its justification cited
  `ABORT_POLL_MS`, which exists only in the *drain* block — the *connect* phase runs 45–80s with no
  abort poll, so the cut made a pre-existing double-`TorManager` race fire routinely).
* **`ALL_TRANSPORTS` → `Record<TransportType, true>`** so a new transport fails the build instead of
  silently dropping a saved pref (`meek_lite` was being discarded).
* **`MirrorSet`**: `connectSecondary` no longer throws uncaught when Tor is offline; pending
  pre-connect retries are abandoned if the mirror was de-listed (was resurrecting dropped mirrors).
* **`useScrollChrome`**: animations now stopped on unmount (regression test confirmed to fail against
  the old code).
* **Instant refresh**: `urgent` flag through AppRuntime's emit pipeline; non-urgent snapshots
  deferred via `InteractionManager.runAfterInteractions`; `maintainVisibleContentPosition` on
  ChannelView/GroupView/ConversationView/ThreadView; new-posts count wired to the return-to-top
  bubble. ⚠ `startTransition` is **inert app-wide** — `useSyncExternalStore` hardcodes `SyncLane`,
  and `newArchEnabled=false` (Paper) returns `SyncLane` for every update regardless. Verified in RN
  source. Don't reach for it until the new-arch migration.
  ⚠ `GroupView`'s `onContentSizeChange` was calling `scrollToEnd()` on *any* content-size change and
  would have defeated `maintainVisibleContentPosition` entirely — gated on the jump signal.

---

## 4. RELAY (SSH audit, read-only — nothing changed on the box)

`root@43.98.175.213`, key `C:\Users\husam\.ssh\id_stiq`. tor **0.4.9.11** from the official TPO apt
repo, `pow` module compiled in, `unattended-upgrades` actively tracking `origin=TorProject` (the
EOL-tor outage fix has stuck and is self-maintaining). Single-onion mode live. 3 v3 onions; relay +
dashboard client-auth gated. `stiq-relay` (khatru) + `stiq-organizer` healthy.

**The relay has zero visibility into which Tor engine a client uses** — tor terminates the onion
protocol and hands off a plain loopback WebSocket. So "make the relay Arti-compatible" is a no-op by
construction. Nothing to change.

⚠ **Two non-Arti findings, NOT acted on (production, outward-facing — need the user's call):**
1. The **SSH-recovery onion has no client authorization** while its two siblings do.
2. An **undocumented `nostr-rs-relay` Docker container** has been running ~3 weeks on a memory-tight
   box, unaccounted for in the repo.
Plus drift: stale unit name in `relay/deploy/tor_defense_check.sh` (`tor@stiq-client` vs real
`tor@stiqclient`).

---

## 5. IMMEDIATE NEXT STEPS, IN ORDER

1. **Finish the §1 wedge fix.** Nothing ships before this.
2. **Apply the TS one-liner so the probe covers PUBLIC communities.** Rust side is done and
   backward-compatible. `onion_auth: None` means *public onion*, NOT "no relay" — so public-community
   users currently still hit the false-`connected` bug. Needed:
   * `client/src/tor/types.ts` — add `relayOnion?: string;` to `TorStartConfig` next to `onionAuth`.
   * `client/src/tor/bridges.ts` — add `relayOnion?: string;` to `buildStartConfig()`'s `opts` type,
     and in its returned object literal add
     `...(opts?.relayOnion ? {relayOnion: opts.relayOnion} : {}),`
   * `client/src/tor/TorManager.ts` — populate `merged.relayOnion` from the active community's relay
     `.onion` host (the WS host the app dials regardless of auth), alongside the existing
     `merged.onionAuth` population.
3. **Rebuild both ABIs**, then **one definitive full `npx jest --runInBand` on a quiet tree.**
   ⚠ Two full runs today died mid-run (after 138 and 2 suites) — a concurrently-edited tree makes
   full-suite results meaningless. Per-lane results are green: `src/tor`+`src/nostr` 739/739,
   `src/ui` 150/150, tsc clean repo-wide, lint 0 errors.
4. **Device smoke**, then **commit + push. DO NOT MERGE.**

## 6. DEFERRED (tracked, not blocking)
* **arti-client 0.28 → 0.44** (= Arti 2.5.0; our pin is Arti **1.4.1**, ~15 months old). Evaluated in
  `ARTI_UPGRADE_EVALUATION_2026-07-27.md`: no live CVE, all 8 APIs we use verified present against
  0.43 source, all 6 feature flags unchanged, MSRV 1.91 fine. Wins: congestion control default, CGO
  stable, and **Arti 2.4.0's onion-service CLIENT connectivity fixes** — 100% of our traffic. ~½–1 day.
* **PoW under load unproven** — an idle relay serves non-PoW clients fine, so no test so far proves
  the client can actually solve a puzzle. Only fails when users need it most.
* `ProgressBar.tsx:43` is the only JS-driven animation in non-test `src` (`useNativeDriver: false`,
  no `isInteraction: false`) — chains a 300ms interaction handle per tick and can starve deferred
  flushes for most of a connect.
* `removeClippedSubviews` + `maintainVisibleContentPosition` pairing in `ThreadView`/`GroupView`, and
  `inverted` + the same in `ConversationView` — smoke-test.
* `useRuntimeSlice` has **zero production consumers**; App.tsx's copy is what runs.
* Per-space "N new" counts for channels/groups/DMs (deliberately not built — they already update live).
* Background-sync abort can't be observed inside `TorManager.connect()`; a real fix threads an abort
  signal in. A longer wait only shortens the window.

## 7. TRAPS (hard-won, will cost hours to rediscover)
* Arti logs via `tracing`, not `log` — without the bridge you debug blind and misread cache-warm
  bootstraps as working connections.
* A 2.2s "bridge connect" fetching 9906 microdescriptors is a **cached directory**, not a working path.
* `adb shell` inside a `while read` loop eats stdin and silently truncates the loop — use `</dev/null`.
* **Google Play Protect blocks `adb install`** behind a "Send app for a security check?" modal.
  Answer **Don't send** — uploading this APK to Google contradicts the operator-anonymity model.
  Auto-dismissing helper:
  `C:\Users\husam\AppData\Local\Temp\claude\D--stiq\d3dcae49-6296-4c3b-a3a6-d0a1bba9bd8b\scratchpad\install.sh`
* Host `cargo build`/`cargo test` **cannot** work on this machine (no host C compiler; rustup's
  bundled MinGW is link-only). Cross-compile and run unit tests on-device via `/data/local/tmp`.
  `compression` stays off for the same reason (host lacks `dlltool.exe`) — it is NOT an Android limit.
* NDK: `D:\Programs\ndk\27.2.12479018`. `JAVA_HOME`: `C:\Program Files\Android\Android Studio\jbr`.
  Cargo LTO over 417 crates takes several minutes — it is not hung.
* Never run two jest suites at once; always `--runInBand`.
* `libarti_mobile.so` is **gitignored** for both ABIs — a stale one is a local artifact, invisible in
  a diff. Check bytes, not timestamps.
