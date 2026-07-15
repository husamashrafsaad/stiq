# Tor Stability + Speed — Implementation Handoff

**Written:** 2026-07-15 · **Branch:** `worktree-tor-stability-speed` · **Worktree:** `D:\stiq\.claude\worktrees\tor-stability-speed`
**Status:** ✅ IMPLEMENTED · verified green · reviewed · committed. **NOT merged · NO server deploy · NO APK built.**
**Companion docs (same branch):** `TOR_STABILITY_SPEED_PLAN.md` (the plan we executed) · `TOR_WORKSTREAM_COORDINATION.md` (cross-session file-claim contract, status=DONE) · `deploy/RUNBOOK_SINGLE_ONION.md` (server flip procedure).

This doc is the single source of truth for the state of this workstream so nothing is lost after a compaction. Read this first.

---

## 0. TL;DR — what happened

We took the committed study/plan (`TOR_STABILITY_SPEED_PLAN.md` @f0eb742) and, on Husam's "apply it" go, executed it: Phase A (inline manifest groundwork) → Phase B (4 file-disjoint parallel agents: W1/W2 Opus, W3/W4 Sonnet) → Phase C (cross-file wiring + full verify + 1 reviewer pass + 2 fixes) → per-slot commits. Result: **7 commits, 29 files, +2503/−166 lines. tsc 0 · jest 2515 pass · lint 0 new errors.** Native Kotlin is reasoned-correct but **not compiled** (worktree can't build native — that happens at the APK build). Server single-onion is **repo + runbook only**, no live box change.

**Theory of change (unchanged from the plan):** *Never re-pay a cost you already paid, and never volunteer to pay it again.* Keep the bootstrapped daemon alive through backgrounding (dormancy), adopt a surviving daemon instead of killing it (reattach), defend the process from the OS (battery/OEM), halve onion rendezvous server-side (single-onion). Every change is flag- or config-revertable. The JS Tor surface stays frozen so an Arti backend can slot in later.

---

## 1. Commit stack (on top of plan @f0eb742)

```
<handoff commit>  docs(tor): implementation handoff        ← this file
b772e25  tor-ss: coordination doc -> DONE
a8c553c  tor-ss(W1+C): dormancy ON as background policy + reliability nudge wiring
f840755  tor-ss(W2): native daemon reattach + service stickiness + neutral notification
2815c33  tor-ss(W3): battery-optimization exemption + OEM reliability UI
075ab2f  tor-ss(W4): server whole-instance single-onion (repo + runbook, no live deploy)
3df81b7  tor-ss(S0): manifest groundwork — Doze-exemption permission + TorService stopWithTask=false
f0eb742  docs(tor): stability+speed study, implementation plan, coordination contract   ← plan baseline
768b123  (master) fix(stiq): heal channel/phonebook dark-screen crash + invite-link UX  ← branch point
```

Each slot is one commit, prefixed `tor-ss(W#):`. Commits used explicit `git add -- <paths>` (never `-a`) to dodge the shared-worktree index race. Working tree is clean.

---

## 2. What each slot changed (with the files it owns)

### S0 — manifest groundwork (`3df81b7`)
- `client/android/app/src/main/AndroidManifest.xml`: added `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` permission; added `android:stopWithTask="false"` on the TorService `<service>`.
- Flipped coordination doc → IMPLEMENTING.

### W1+C — dormancy ON (client) + Phase C wiring (`a8c553c`) · was Opus
**Files:** `client/src/config.ts`, `client/App.tsx`, `client/src/tor/dormancy.ts`(+test), `client/src/tor/foregroundLock.ts`(+test), `client/src/background/syncTask.ts`(+test).
- `TOR_DORMANCY` flipped `false→true` in `config.ts` (kept as the 1-line rollback switch).
- **Background** (`App.tsx` `enter()` ~line 2339): after the same 30s grace, `torDormant()` (SIGNAL DORMANT) and keep the daemon **alive** — no `manager.disconnect()`, no `stopService`. Publishes the live daemon via `setDormantDaemon()` for adoption. Closes the relay under `suppressReconnect`. **Teardown kept ONLY as a fallback** when there is no live daemon (`!manager.isLive()`) or no native module to signal through.
- **Foreground** (`exit()` ~2398): `torActive()` (SIGNAL ACTIVE) **before** the liveness check; then `resumeFromDormant(bounce)` reopens the relay, coordinating with any in-flight background sync via the existing abort/wait handshake; an OEM-killed daemon falls through to the cold `runCascade()`.
- **WorkManager sync adopts the dormant daemon** (`syncTask.ts`): ACTIVE → drain over the existing daemon → re-DORMANT in `finally`, **skipped if the app resumed mid-sync** (`foregroundOwnsTorNow()` gate). Never builds/tears down a second TorManager. The adopt handshake + all cross-driver ownership live in `foregroundLock.ts` (`setDormantDaemon`/`adoptableDormantDaemon`) — contract C5.
- **Network-change-while-dormant** latches a boolean (`networkChangedWhileDormant`, ~line 631/1635) → forces exactly one relay bounce on the next `exit()`.
- **Phase C wiring:** one-time battery-exemption nudge in `App.tsx` right after `void requestNotificationPermission();` (~line 2485). Imports from `./src/power/reliability`. Fires the OS dialog only when `maybePromptReliability()` is true AND not already exempt; records dismissal only after actually asking (so a later-revoked exemption re-nudges). Contract C3 (App.tsx is the single call site).
- **No new `manager.disconnect()` lifecycle call site** — the one existing call was relocated into a `teardownTor()` helper (~line 1189) and reused.
- +32 jest tests (dormancy state machine, adopt handshake, sync-doesn't-re-dormant-after-foreground-return, dormancy-failure→teardown-fallback, network-bounce).

### W2 — native reattach + service stickiness + neutral notification (`f840755`) · was Opus
**Files:** `client/android/app/src/main/java/com/stiq/client/StiqTorModule.kt`, NEW `StiqTorService.kt`, `StiqSyncService.kt`, `res/values/strings.xml`, the TorService `<service>` block of `AndroidManifest.xml`, `proguard-rules.pro`.
- **Reattach fast-path** in `startTor()` gated by a module `private const val TOR_REATTACH = true` (1-line rollback). `tryReattach()` (~line 1112): if the control socket is alive AND a persisted **config fingerprint** matches (transport mode + bridge set, written only on a successful connect), then repoint PTs via `SETCONF ClientTransportPlugin`, SIGNAL ACTIVE, rebind the service, re-arm the control monitor, and emit the standard `StiqTorStatus` `connected`. **ANY fingerprint mismatch or step failure falls through to the unchanged wait-for-exit / force-kill / full-restart path.** No new @ReactMethod, no new event kinds (contract C2).
- **`StiqTorService` subclass** (NEW, runs in `:tor`): promotes the tor-android daemon to a foreground service with a **neutral IMPORTANCE_MIN "Stiq · connected"** notification. KEY FINDING: the bundled `tor-android:0.4.8.22` AAR ships **no `res/` and no `startForeground`/Notification code at all** → resource override was impossible; subclassing was the only route, and it doubly satisfies `startForegroundService`'s 5s promotion deadline. Manifest `<service>` `android:name` → `.StiqTorService`, preserving `:tor` / `stopWithTask="false"` / `dataSync` / `exported="false"` (contract C4).
- **`StiqSyncService` fix (G5):** now calls `startForeground()` (silent IMPORTANCE_MIN) in `onCreate` and `stopForeground(STOP_FOREGROUND_REMOVE)` on task finish — fixes the `ForegroundServiceDidNotStartInTimeException` risk on API 31+.
- `startService` → `startForegroundService` (API26+ guard); `ptStateDir` moved from `cacheDir` to a subdir of the persistent `getDir("TorService")`; torrc dormancy branch `DormantClientTimeout 600 → 86400` (contract C1: explicit-signal-only dormancy).

### W3 — battery exemption + OEM reliability UI (`2815c33`) · was Sonnet
**Files:** NEW `StiqPowerModule.kt`, NEW `StiqPowerPackage.kt`, `MainApplication.kt` (1-line registration), NEW `client/src/power/reliability.ts`(+test), NEW `client/src/app/screens/ReliabilitySheet.tsx`, `client/src/app/screens/SettingsScreen.tsx`.
- `StiqPowerModule` (name `"StiqPower"`): `isIgnoringBatteryOptimizations`, `requestIgnoreBatteryOptimizations`, `getDeviceVendorInfo`. API-guarded, never throws to JS. New native power surface lives HERE, not on the frozen StiqTor module.
- `reliability.ts`: absent-safe wrapper + `classifyOem()` (aggressive: xiaomi/redmi/poco, huawei/honor, oppo/realme, vivo/iqoo, oneplus, meizu, asus; moderate: samsung; else clean) + single `RELIABILITY_COPY` object (dontkillmyapp-style per-vendor step lists, i18n-ready) + `maybePromptReliability()` (dismissal persisted in AsyncStorage key `stiq.power.reliabilityPromptDismissed`).
- `ReliabilitySheet.tsx`: mirrors `ConnectionSheet` chrome; live exemption status, "Allow background connection" button, per-OEM steps, recents-lock tip.
- `SettingsScreen.tsx`: Reliability row + OK / Action-needed pill in the CONNECTION section.
- +12 reliability tests.

### W4 — server whole-instance single-onion (`075ab2f`) · was Sonnet · **repo + runbook ONLY**
**Files:** `deploy/stiq-up.sh`, `deploy/README.md`, NEW `deploy/RUNBOOK_SINGLE_ONION.md`, `relay/deploy/torrc`, `relay/deploy/README.md`, `relay/deploy/stiq-vanguards.service`, `relay/deploy/tor_defense_check.sh`. **No Go, no client changes.**
- All gated behind `RELAY_SINGLE_ONION` (default ON) with a `--no-single-onion` escape; also `SAFE_BROWSING_TOR` (default 0) to force the second instance.
- New `stiq-base.conf` drop-in: `SocksPort 0` + `HiddenServiceNonAnonymousMode 1` + `HiddenServiceSingleHopMode 1`, written before the HS drop-ins, idempotent.
- Conditional client-only `tor@stiq-client` instance (`SocksPort 127.0.0.1:9050`, no HS blocks) provisioned only when Safe-Browsing is configured — so `STIQ_TOR_SOCKS` keeps working under `SocksPort 0`. Otherwise Safe-Browsing 503s closed by design.
- Vanguards skipped under single-onion; stale vanguards/ControlPort docs reconciled (they described behavior that was never actually live). `tor_defense_check.sh` asserts the two mode flags + `SocksPort 0` + all three HS dirs.
- `RUNBOOK_SINGLE_ONION.md`: (a) **client-auth × single-onion compat GATE** on a throwaway onion — abort the flip if tor rejects the combo (client-auth wins); (b) prod flip (`.onion` unchanged, v4 codes still gate); (c) rollback (delete drop-in + reload).
- `bash -n` clean.

---

## 3. Verification (as of `b772e25`)

- **tsc:** `npx tsc --noEmit` → 0 errors.
- **jest:** `npx jest` → **2515 pass**, 1 skipped, 0 fail, 244 suites (baseline was 2497). The "worker failed to exit gracefully" line is pre-existing `fmd` timer-leak noise, not a failure.
- **lint:** `npm run lint` → the only 2 errors are **pre-existing** and in files OUTSIDE this workstream (`src/app/screens/OnboardingScreen.test.tsx` `import/first`, `src/research/fmd/prototype.test.ts` unused `dk`). All 24 owned/new files are lint-clean.
- **Native Kotlin: NOT compiled** (worktree has no Gradle build for native). W2/W3 Kotlin is idiomatic and reasoned-correct; the real compile check is the APK build from the main checkout after merge.

Run these from `client/` after `New-Item -ItemType Junction client\node_modules -Target D:\stiq\client\node_modules` (the junction already exists in this worktree). NEVER `npm install/ci` in a worktree.

---

## 4. Review pass + the 2 fixes applied (already committed)

One Sonnet code-reviewer pass over the full branch diff. Verdict was FIX-FIRST; both actionable findings are fixed:

1. **[real bug, FIXED in `StiqTorModule.kt`] Control-monitor socket/thread leak on in-process reattach.** The control-monitor thread parks in a blocking `readLine()` (~line 403) and only exits on EOF (daemon death). `tryReattach()` arms a NEW monitor **without** killing the daemon, so a prior-generation monitor would stay blocked forever (a live daemon never sends EOF) → leaked thread + socket. Fix: track the current monitor's socket in a `@Volatile controlMonitorSocket` field (~line 85), close it at the top of `startControlSocketMonitor` to unblock the superseded reader, publish the new socket after auth, null it on clean exit. Reachable in production on any in-process reattach (process-death reattach doesn't leak — the old thread died with the old process).

2. **[doc, FIXED in `dormancy.ts` + `App.tsx`] `torDormant`/`torActive` over-claimed "delivery" detection.** They return `true` whenever the native module is present (the call is fire-and-forget; native swallows errors and always resolves), so the doc's "false when the call failed" was unreachable. **We deliberately did NOT take the reviewer's suggested code-fix** (await + native reports 250 → teardown on failure): tearing down a warm, bootstrapped daemon over a transient control-socket hiccup **contradicts the theory of change**. A live daemon whose idle signal doesn't land is correctly kept warm; a genuine death is caught by the always-attached control-socket monitor + the `isLive()` checks in `enter()`/resume. So we corrected the docs to describe best-effort **dispatch** (not delivery) semantics. Behavior is unchanged and correct.

3. **[LOW, intentional, no change] Nudge re-checks each launch** for an aggressive-but-exempt device (dismissal only persisted after actually asking). By design so a later-revoked exemption re-nudges; it's a non-blocking fire-and-forget IIFE, no dialog shown, negligible cost.

---

## 5. Cross-slot contracts (still relevant at merge/rebase time)

- **C1** — W2 sets `DormantClientTimeout 86400`; W1 relies on explicit-signal-only dormancy. Neither may reintroduce auto-dormancy.
- **C2** — W2 reattach emits only existing `StiqTorStatus` kinds (final `connected`). TorManager needs zero changes.
- **C3** — W3 exports `maybePromptReliability()` but does NOT touch `App.tsx`; Phase C wired the single call site.
- **C4** — `AndroidManifest.xml` owned by S0 EXCEPT the TorService `<service>` block (W2's subclass swap).
- **C5** — `foregroundLock.ts` owned by W1; all cross-driver (foreground / background-sync / dormant-adopt) ownership logic lives there.

---

## 6. Behavioral invariants that CHANGED (any future/parallel work must respect)

1. **Background ≠ Tor dead.** Backgrounding now goes DORMANT and keeps the daemon alive indefinitely. Do NOT add `manager.disconnect()` on lifecycle/background paths; route lifecycle needs through `dormancy.ts` / `foregroundLock.ts`.
2. **`startTor()` may reattach.** It can resolve in <1s by adopting a running daemon — a `connected` may arrive with NO preceding `starting→bootstrapping` sequence. Don't assume the full event sequence.
3. **JS Tor surface is FROZEN** (Arti-swappable): `startTor/stopTor/newCircuit/setDormant/setActive/getHttpTunnelPort/getNetworkClass` + events `StiqTorStatus`/`StiqTorNetworkChange`. New native power/OEM APIs go in `StiqPowerModule`, not `StiqTorModule`.
4. **Server tor gets `SocksPort 0`** (after the flip). Anything needing a Tor SOCKS client on the relay box must use the `tor@stiq-client` instance (127.0.0.1:9050, only exists when Safe-Browsing is on) or bring its own. Don't re-add `SocksPort` to the main instance.
5. **WorkManager sync adopts the dormant daemon** (ACTIVE→sync→DORMANT via `foregroundLock.ts`). Preserve that handshake if you touch background sync.
6. **FGS notification is neutral** ("Stiq · connected", IMPORTANCE_MIN, no "Tor"). Don't add Tor-referencing notifications.

---

## 7. USER-OWNED next steps (nothing below was done)

1. **Merge** `worktree-tor-stability-speed` → master.
2. **Build + install the arm64 APK from the MAIN checkout** (`client/CLAUDE.md`: `npm run verify-deps` → `cd client/android && ./gradlew assembleDebug`; install `app-arm64-v8a-debug.apk`). This is where the W2/W3 native Kotlin actually compiles — treat the build as the real native check.
3. **Server single-onion flip** — SEPARATE, run over SSH per `deploy/RUNBOOK_SINGLE_ONION.md` (server: `root@43.98.175.213` with `id_stiq` key). **Must pass the client-auth × single-onion compat gate on a throwaway onion first** — if tor rejects the combo, abort and keep 3-hop (client-auth is non-negotiable).
4. **On-device measurement** (plan §2 targets): background 5min→foreground **<1s**; swipe-away→reopen **<3s**; post RTT **−30–50%** (after the server flip); deep-sleep survival with exemption granted.
5. **Cherry-pick the coordination doc to master** so parallel sessions see the file claims: from the main checkout, `git cherry-pick b772e25` (or just copy `TOR_WORKSTREAM_COORDINATION.md`).

**Rollback levers — and their real limits (corrected, finding X2):**

| Lever | Reverts | Does NOT revert |
|---|---|---|
| `TOR_DORMANCY=false` (`config.ts`) | background dormancy policy | — |
| `TOR_REATTACH=false` (`StiqTorModule.kt`) | daemon adoption on `startTor()` | — |
| `stiq-up.sh --no-single-onion` | server single-onion (`.onion` unchanged, zero data loss) | — |

**The flags are NOT a full rollback, and the previous wording implied they were.** Neither flag
gates the **S0/W2 manifest changes** — `stopWithTask=false` and the persistent `IMPORTANCE_MIN`
foreground-service notification ship regardless of both. They are compiled into the APK, so
reverting them requires a **code change and a rebuild**, not a flag flip. Anyone reaching for
"just turn the flags off" during an incident needs to know that before they reach.

Single-onion rollback specifics (corrected):
- Use **`restart`, not `reload`** — a reload does not reliably un-apply `SocksPort` /
  `HiddenServiceSingleHopMode`, so you can believe you rolled back while tor is still single-hop.
- **Release `9050` first** if `tor@stiq-client` is running, or tor cannot rebind its default
  SocksPort and the box wedges with every onion down. `stiq-up.sh --no-single-onion` now does this
  in the right order for you; the by-hand path does not. See `RUNBOOK_SINGLE_ONION.md` Part (c).
- The choice is now **remembered** (`/var/lib/stiq/single_onion.choice`) — a later routine re-run
  will not silently re-flip it back on.

---

## 8. Key file:line landmarks (post-change; may drift after merge — search the symbol)

- `client/src/config.ts:83` — `TOR_DORMANCY = true`.
- `client/App.tsx` — `teardownTor()` ~1189 · `networkChangedWhileDormant` latch ~631/1635 · `enter()`/`resumeFromDormant()`/`exit()` ~2339–2406 · reliability nudge ~2485 (after `requestNotificationPermission`).
- `client/src/tor/dormancy.ts` — `torDormant()`/`torActive()` (best-effort dispatch).
- `client/src/tor/foregroundLock.ts` — `setDormantDaemon()`/`adoptableDormantDaemon()` adopt handshake.
- `client/src/background/syncTask.ts` — adopt-dormant-daemon branch (ACTIVE→sync→re-DORMANT).
- `StiqTorModule.kt` — `controlMonitorSocket` field ~85 · `startControlSocketMonitor` ~270 · `sendControlSignal` ~811 · `setDormant`/`setActive` ~901/914 · `TOR_REATTACH` + `tryReattach` ~1112 · `buildTorrc` `DormantClientTimeout 86400`.
- `StiqTorService.kt` — the neutral-notification subclass.
- `client/src/power/reliability.ts` — `classifyOem` / `maybePromptReliability` / `RELIABILITY_COPY`.
- `deploy/stiq-up.sh` — `RELAY_SINGLE_ONION` gating, `stiq-base.conf` writer, `tor@stiq-client` provisioning.
- `deploy/RUNBOOK_SINGLE_ONION.md` — the compat gate + flip + rollback.

---

## 9. Environment / gotchas (repo-wide, apply to everyone)

- Worktrees lack `client/node_modules` — junction the main checkout's (`New-Item -ItemType Junction ...`). Never npm-op in a worktree. Jest baseline at branch time: **2515** on this branch (2497 on master).
- The git **stash stack is shared** across all worktrees/sessions — never bare `git stash`/`pop`. Use WIP commits or `git stash push -u -m "<tag>"` + `apply <sha>`.
- **Shared-worktree index race** (bit us 2026-07-12): if another session commits near-simultaneously, verify `git status` right before commit and prefer `git add -- <explicit paths>` + `git commit` (no `-a`). We did this for all 7 commits here.
- `AndroidManifest.xml` and `config.ts` are append-hotspots — add new permissions/flags at the TOP of the block on parallel branches to avoid same-anchor Edit conflicts.

---

## 10. Deferred / rejected (recorded, not in scope)

Arti migration (the real long-term fix; `StiqArtiModule` scaffold exists unregistered — this plan kept the JS surface Arti-compatible) · VpnService/Orbot model (rejected unless FGS+exemption proves insufficient) · full native-owned lifecycle inversion (rejected) · WAKE_LOCK (skipped; exemption is the lever) · duress-wipe of the Tor DataDirectory (separate privacy decision, flagged for Husam, NOT this workstream).
