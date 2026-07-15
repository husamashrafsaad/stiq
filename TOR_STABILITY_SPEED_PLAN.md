# Tor Stability + Speed — Study & Implementation Plan

**Branch:** `worktree-tor-stability-speed` · **Status:** PLAN APPROVED-PENDING (docs committed, implementation NOT started)
**Companion doc:** `TOR_WORKSTREAM_COORDINATION.md` (read it before touching any file listed there, from ANY branch)
**Study date:** 2026-07-15, verified against master @768b123 by 4 parallel research agents (all findings below carry file:line receipts).

---

## 1. Theory of change

The original hypothesis was "STIQ embeds Tor in the app lifecycle and re-derives everything from scratch each open."
The code says otherwise. What actually exists today:

- Tor already runs as a **typed foreground service** — `org.torproject.jni.TorService` (tor-android 0.4.8.22, `client/android/app/build.gradle:183`) in its own `:tor` process with `foregroundServiceType="dataSync"` (`AndroidManifest.xml:90-94`). Permissions `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_DATA_SYNC`, `POST_NOTIFICATIONS` are declared.
- Tor's **DataDirectory is already persisted and never wiped**: `getDir("TorService")/data` (`StiqTorModule.kt:456-457`); no code path deletes it (verified incl. duress wipe). Consensus + guards survive restarts today. "Warm bootstrap" already exists.
- **Last-good bridge caching already exists**: `client/src/tor/bridgeCache.ts`, 14-day TTL, per-network-class keys, retried first by `connectBest`/`connectGuided` (`client/App.tsx:816-877,1044-1157`).
- **PTs are in-JVM** via IPtProxy 5.5.0 gomobile Controller; zero `Runtime.exec`/`ProcessBuilder` anywhere. No phantom-process exposure.
- **Dormancy is fully scaffolded ship-dark**: native `setDormant()/setActive()` (`StiqTorModule.kt:829,842`), JS wrapper `client/src/tor/dormancy.ts`, AppState wiring in `client/App.tsx:1242-1245,1307-1314,2303-2324`, all gated by `TOR_DORMANCY=false` (`client/src/config.ts:83`).

The *real* gaps, in impact order:

| # | Gap | Evidence | Fix (workstream) |
|---|-----|----------|------------------|
| G1 | **The app volunteers to kill Tor on background** — 30s grace timer then `manager.disconnect()` (`App.tsx:1319-1326`), WorkManager polls after. Every foreground return re-pays daemon start + circuit build. | App.tsx:1229-1329 | W1: flip dormancy ON, harden interplay |
| G2 | **No reattach path** — if the main process dies but `:tor` survives (swipe-away on clean Android), `startTor()` treats the healthy 100%-bootstrapped daemon as stale: polls up to 12s for it to *exit*, force-kills it, full restart (`StiqTorModule.kt:466-503`). In-place restart is impossible (`tor_run_main` re-entry SIGABRT, `StiqTorModule.kt:42-52`). | StiqTorModule.kt:207-255,466-503 | W2: adopt running daemon |
| G3 | **No Doze/OEM defenses** — `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` absent, no WAKE_LOCK, no OEM allowlist guidance anywhere. | AndroidManifest.xml; grep clean | W3: exemption + reliability UI |
| G4 | **Relay is a full anonymous onion (~6 hops)** — no `HiddenServiceNonAnonymousMode` anywhere; the box's location is already public (IP in `relay/deploy/*.py`). | deploy/stiq-up.sh:590-601 | W4: whole-instance single-onion |
| G5 | *Latent bug (bonus):* `StiqSyncService` is launched via `startForegroundService()` (`StiqUnifiedPushReceiver.kt:43`) but never calls `startForeground()` → `ForegroundServiceDidNotStartInTimeException` risk on API 31+. | StiqSyncService.kt:19 | W2 (same file family) |
| G6 | *Minor:* `TorService` started with plain `startService()` (`StiqTorModule.kt:609,614`) — background-start restricted on API 26+; matters for WorkManager-initiated starts. PT state dir sits in `cacheDir` (`StiqTorModule.kt:458`), OS-clearable. | StiqTorModule.kt | W2 |

**Theory of change:** *Never re-pay a cost you already paid, and never volunteer to pay it again.*
(1) Keep the bootstrapped daemon alive through backgrounding (dormancy — G1). (2) When the UI dies anyway, adopt the surviving daemon instead of killing it (reattach — G2). (3) Defend the process against the OS (exemption + OEM guidance — G3). (4) Halve onion rendezvous cost server-side (single-onion — G4). Every change is flag-gated or config-revertable.

**Future-proofing:** no deep re-architecture of the C-tor stack. An unregistered `StiqArtiModule` scaffold already mirrors the `StiqTor` JS surface (dead code, found in research) — the eventual Arti migration is the successor to all of this. Therefore: **every change here must keep the JS control surface (`startTor/stopTor/newCircuit/setDormant/setActive/getHttpTunnelPort/getNetworkClass` + `StiqTorStatus`/`StiqTorNetworkChange` events) identical**, so an Arti backend can slot in behind it later. No new event names, no new lifecycle verbs (reattach hides behind `startTor`).

**Decisions locked by Husam (2026-07-15):** dormant **indefinitely** on background (no idle cutoff); single-onion = **whole tor instance** (relay + dashboard + SSH onions all single-hop, SocksPort 0, optional second client-only instance for Safe-Browsing); notification = **neutral wording, no "Tor", IMPORTANCE_MIN**; VpnService and full native-lifecycle inversion **rejected/deferred** (FGS already exists; Arti is the real successor); WAKE_LOCK skipped (exemption is the lever).

---

## 2. Expected outcomes (measurement targets)

| Scenario | Today | Target |
|---|---|---|
| Background 5 min → foreground | full reconnect (teardown at 30s) | **< 1s** (SIGNAL ACTIVE) |
| Swipe-away → reopen (clean Android) | ~20–60s (daemon killed or force-killed + restart) | **< 3s** (reattach to live daemon) |
| Cold start (process fully dead) | warm-ish already (persisted DataDirectory) | unchanged (verify no regression) |
| Post publish RTT | ~6-hop rendezvous | **−30–50%** (~3-hop, server-side only) |
| Deep-sleep survival (pocket, hours) | Doze suspends | survives with exemption granted (clean Android); best-effort + guidance on MIUI-class OEMs |

---

## 3. Workstreams

### Phase A — S0 groundwork (serial, tiny, done inline by orchestrator — no agent)

One commit that touches the shared files so Phase B slots are file-disjoint:

1. `client/android/app/src/main/AndroidManifest.xml`:
   - add `<uses-permission android:name="android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS" />`
   - add explicit `android:stopWithTask="false"` on the `org.torproject.jni.TorService` `<service>` entry (documents intent; W2 may later replace this block — see contract C4).
2. `TOR_WORKSTREAM_COORDINATION.md` status flips to IMPLEMENTING.

### Phase B — four parallel, file-disjoint slots

> Launch all four in ONE message. Each brief below is self-contained (receipts embedded) — implementation agents must NOT re-explore the codebase beyond their owned files. Each returns: a ≤40-line summary (what changed, contract compliance, test results) — no file dumps.

---

#### W1 — Dormancy ON + background policy · **Opus, effort high** *(subtle multi-driver concurrency)*

**Owned files:** `client/src/config.ts`, `client/App.tsx`, `client/src/tor/dormancy.ts`, `client/src/tor/foregroundLock.ts`, `client/src/background/syncTask.ts`, `client/src/background/syncSchedule.ts`, new/updated jest tests for these.
**Forbidden:** all Kotlin, `SettingsScreen.tsx`, manifest, `torSocket.ts`, `TorManager.ts` (read-only reference).

**Current behavior (receipts):**
- `TOR_DORMANCY=false` at `config.ts:83`. AppState subscription `App.tsx:1229`; on `'background'`: 30s grace → `desiredConnected=false` + `manager.disconnect()` (`App.tsx:1319-1326`), WorkManager scheduled (`App.tsx:1306`), PIN lock (`:1301`), deferred emits parked (`setAppBackgrounded(true)`, `:1288`). On `'active'`: cancel WorkManager, reconnect if `!manager.isLive()` (`:1253`) after background-sync handoff via `requestBackgroundSyncAbort`/`waitForBackgroundSyncRelease` (`foregroundLock.ts`).
- Dark path (code present, off): `torDormant()/torActive()` (`dormancy.ts`), `enter()/exit()` closures `App.tsx:2303-2324`, wired at `App.tsx:1242-1245,1307-1314`.
- `syncTask.ts:179` builds its OWN TorManager for background sync; disconnects at 209/238/311; ownership arbitrated by `foregroundLock.ts` (`foregroundOwnsTorNow`/`backgroundSyncOwnsTorNow`).
- Network change: `StiqTorNetworkChange` listener `App.tsx:1598` bounces relay WS if `isLive() && !dormant`.

**Changes:**
1. Flip `TOR_DORMANCY` → `true` (`config.ts:83`). Keep the flag (it is the rollback switch).
2. Background path: replace teardown-after-grace with `enter()` (SIGNAL DORMANT) after the same 30s grace. **Keep teardown as fallback** when dormancy fails (native promise rejects) or Tor isn't live. Keep PIN-lock, emit-parking, and WorkManager scheduling exactly as-is (sync is still wanted while backgrounded).
3. Foreground path: `exit()` (SIGNAL ACTIVE) before the relay-WS liveness check; if daemon died anyway (OEM kill), fall through to the existing reconnect cascade unchanged.
4. Background-sync interplay: when WorkManager sync fires while foreground left Tor dormant, `syncTask.ts` must **adopt the existing daemon** (ACTIVE → sync → re-DORMANT) instead of building a second TorManager/teardown. Extend the `foregroundLock.ts` handshake for this; the re-DORMANT must not fire if the app returned to foreground mid-sync (check lock owner before signaling).
5. Network-change while dormant: do nothing (stay dormant); on next `exit()`, force one relay-WS bounce if a network change was seen while dormant (record a boolean).
6. Long-lived streams: do NOT rely on tor auto-dormancy; explicit signals only (see contract C1 — W2 raises `DormantClientTimeout` to 86400 so foreground idle never auto-dormants under the feed WS).

**Acceptance:** jest green (2497 baseline + new dormancy state-machine tests: background→dormant, foreground→active, sync-adopts-dormant, sync-doesn't-re-dormant-after-foreground-return, dormancy-failure→teardown-fallback); `tsc --noEmit` clean; no new `manager.disconnect()` call sites.

---

#### W2 — Reattach + service stickiness + sync-service fix + neutral notification · **Opus, effort high** *(native lifecycle, AAR spelunking)*

**Owned files:** `client/android/app/src/main/java/com/stiq/client/StiqTorModule.kt`, `StiqSyncService.kt`, `client/android/app/src/main/res/values/strings.xml` (or new Kotlin service subclass file), the `TorService` `<service>` block of `AndroidManifest.xml` ONLY (contract C4), `client/android/app/proguard-rules.pro` if needed.
**Forbidden:** all TS/JS, `MainActivity.kt` (moveTaskToBack stays as-is, `MainActivity.kt:45-49`), `MainApplication.kt` (W3 owns it), manifest outside the TorService block.

**Current behavior (receipts):**
- `startTor()` (`StiqTorModule.kt:429,581-617`): binds+starts `TorService` via plain `startService()`/`bindService(BIND_AUTO_CREATE)` (`:609,614`); before starting, polls `isTorControlAlive()` up to 12s waiting for a previous daemon to EXIT (`:466-470`); wedged daemon → `forceKillWedgedTorProcess()` (`:207-255`) kills the `:tor` process by pid.
- In-place restart impossible: `tor_run_main` re-entry SIGABRT (`:42-52,165-172`). IPtProxy `Controller` is a per-process singleton (`:68,935-950`); PTs restart fine in-process (`:441-445,654-658`). PT SOCKS listener lives in the **main** process; `ClientTransportPlugin ... 127.0.0.1:$ptPort` is written into torrc at boot (`buildTorrc`, `:967-1087`).
- Control monitoring: `startControlSocketMonitor` (`:257-425`), `SETEVENTS STATUS_CLIENT` + bootstrap regex; events `StiqTorStatus` kinds starting/bootstrapping/connected/error/stopped (`:1091-1144`).
- torrc dormancy branch currently writes `DormantClientTimeout 600`.
- `StiqSyncService` (`StiqSyncService.kt:19`, HeadlessJsTaskService) is started with `startForegroundService()` (`StiqUnifiedPushReceiver.kt:43`) but never calls `startForeground()`.

**Changes:**
1. **Reattach path** in `startTor()`: if `isTorControlAlive()` AND the requested config is compatible with the running daemon (same transport mode + same bridge set — persist a config fingerprint file in the tor service dir at each successful start), then: rebind service, re-open control socket, re-arm `startControlSocketMonitor`, `SIGNAL ACTIVE`, re-start PTs via the Controller singleton and repoint tor at the new PT port via control-socket `SETCONF ClientTransportPlugin=...` (only when transports are in use), then emit the standard `StiqTorStatus` `connected` (contract C2 — no new event kinds). If fingerprint mismatches or any reattach step fails → existing wait-for-exit/force-kill/full-restart path unchanged. Gate the whole path behind a `TOR_REATTACH` boolean constant in the module (default true; single-line rollback).
2. `startService()` → `startForegroundService()` for `TorService` (API 26+ guard), fixing background-initiated starts (WorkManager path).
3. **`StiqSyncService` fix:** call `startForeground()` immediately in `onCreate()` with a silent IMPORTANCE_MIN notification on a dedicated channel, `stopForeground(STOP_FOREGROUND_REMOVE)` when the headless task completes. (Type already declared `dataSync` in manifest.)
4. **Neutral notification:** inspect the tor-android AAR's notification construction. Preferred: override its string/drawable resources in the app (`strings.xml` etc.) → wording "Stiq · connected" (NO "Tor" anywhere), and if the AAR exposes its channel id, recreate that channel with IMPORTANCE_MIN before service start. If resources are not overridable: subclass `TorService` (same `:tor` process) overriding the notification, and swap the manifest `<service>` entry to the subclass (this is the ONLY permitted manifest edit — contract C4).
5. torrc: dormancy branch `DormantClientTimeout 600` → `86400` (contract C1: explicit-signal-only dormancy; foreground idle must never auto-dormant under the feed WS). Keep `DormantTimeoutDisabledByIdleStreams 1`, `DormantCanceledByStartup 1`.
6. Move `ptStateDir` from `cacheDir` to a subdir of the persistent `getDir("TorService")` (`:458`) — PT state survives cache clears.

**Acceptance:** app compiles (`gradlew assembleDebug` NOT required in worktree — compile check via the main-checkout build in Phase C); reattach fingerprint logic covered by a small pure-Kotlin unit test if the module structure allows, else documented manual test matrix in the return summary; JS surface unchanged (no new @ReactMethod, no new event names).

---

#### W3 — Battery exemption + OEM reliability UI · **Sonnet, effort high**

**Owned files:** new `client/android/app/src/main/java/com/stiq/client/StiqPowerModule.kt`, `MainApplication.kt` (registration only), `client/src/app/screens/SettingsScreen.tsx`, new `client/src/app/screens/ReliabilitySheet.tsx`, new `client/src/power/reliability.ts` (TS wrapper + OEM detection), jest tests.
**Forbidden:** `App.tsx` (the one-time nudge is wired in Phase C — contract C3), `StiqTorModule.kt`, manifest (S0 already added the permission).

**Current state (receipts):** no battery-exemption or OEM-guidance code exists anywhere (verified). Settings sections live in `SettingsScreen.tsx` (1519 lines; CONNECTION section at `:592-631` opens `ConnectionSheet.tsx`). Existing permission-prompt pattern to mirror: `requestNotificationPermission()` (`App.tsx:178-190`), fired non-blocking.

**Changes:**
1. `StiqPowerModule.kt` (@ReactMethods): `isIgnoringBatteryOptimizations(): boolean` (PowerManager), `requestIgnoreBatteryOptimizations()` (fires `ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` intent with package URI), `getDeviceVendorInfo(): {manufacturer, brand}`. Register in `MainApplication.kt`.
2. `client/src/power/reliability.ts`: wrapper + `classifyOem()` → tier `aggressive` (xiaomi/redmi/poco, huawei/honor, oppo/realme, vivo/iqoo, oneplus, meizu, asus) / `moderate` (samsung) / `clean`; per-OEM guidance copy (Autostart on, no battery restriction, lock app in recents — dontkillmyapp-style, keep copy in one exported map for future i18n); `maybePromptReliability()` export: returns true if (aggressive OEM OR exemption not granted) and not previously dismissed (persist dismissal in existing settings storage).
3. `ReliabilitySheet.tsx`: mirrors `ConnectionSheet.tsx` patterns — shows exemption status (live re-check on focus), "Allow background connection" button → native request, OEM-specific step list for the detected vendor, "lock in recents" tip. Follow the design system: system fonts, emoji-only icons, existing sheet chrome.
4. `SettingsScreen.tsx`: new row(s) in/after the CONNECTION section (`:592-631`) opening ReliabilitySheet, with a status pill (OK / action needed).

**Acceptance:** jest green incl. new `classifyOem`/`maybePromptReliability` tests; `tsc --noEmit` clean; sheet reachable from Settings; zero App.tsx edits.

---

#### W4 — Server whole-instance single-onion · **Sonnet, effort high** *(repo changes + runbook ONLY — NO live deployment)*

**Owned files:** `deploy/stiq-up.sh`, `relay/deploy/torrc` (reference), `relay/deploy/tor_defense_check.sh`, `relay/deploy/README.md`, `deploy/README.md`, `relay/deploy/stiq-vanguards.service` (+ its wiring in stiq-up.sh), new `deploy/RUNBOOK_SINGLE_ONION.md`.
**Forbidden:** everything under `client/`, `relay/*.go` (Safe-Browsing keeps its `STIQ_TOR_SOCKS` env contract unchanged), `issuer/` (mailbox SOCKS fallbacks are inert in the standard deploy — `RELAY_WS=ws://127.0.0.1:3334` forces the direct branch; do not touch).

**Current state (receipts):**
- `deploy/stiq-up.sh` writes drop-ins under `/etc/tor/torrc.d/` (+ `%include` at `:729-730`). Relay block `:590-601` (`HiddenServiceDir /var/lib/tor/stiq-relay/`, v3, port 80→127.0.0.1:3334, intro-DoS defenses). Dashboard block `:710-720`. Optional SSH-recovery HS appended to the same relay conf (`:622-629`). **One tor process, three onions.**
- Live drop-ins never set `SocksPort`/`ControlPort` (only the unused reference `relay/deploy/torrc:52-53,71-74` does; stiq-up.sh comments `:82-83,1310-1311` claiming ControlPort is always-on are stale/inaccurate — fix them).
- Client-auth: `RELAY_ONION_AUTH=1` default (`:69`); `authorized_clients/community.auth` (`:664`); dashboard has `organizer.auth` (`:705-708`). Keys preserved across re-runs; `.onion` never changes (mode flags don't touch `hs_ed25519_secret_key`).
- SocksPort consumers: `relay/main.go:113-119` Safe-Browsing proxy via `STIQ_TOR_SOCKS` (default `127.0.0.1:9050`), **fails closed** (`safebrowsing.go:113-129,274`) — active only when operator sets `safe_browsing_api_key`.
- No `NonAnonymousMode`/`SingleHopMode` anywhere. Tor from deb.torproject.org apt (`:349-387`), currently 0.4.9.x.

**Changes (all gated behind `RELAY_SINGLE_ONION=1`, default ON, `--no-single-onion` escape):**
1. New drop-in `stiq-base.conf`: `SocksPort 0`, `HiddenServiceNonAnonymousMode 1`, `HiddenServiceSingleHopMode 1`. Written before the HS drop-ins; idempotent re-runs.
2. Safe-Browsing: when `safe_browsing_api_key` is configured (detect however stiq-up.sh/relay config exposes it; if undetectable, key off a new `SAFE_BROWSING_TOR=1` env), provision a second client-only instance `tor@stiq-client` (`/etc/tor/instances/stiq-client/torrc`: `SocksPort 127.0.0.1:9050`, `DataDirectory` per Debian instance convention, no HS blocks) so `STIQ_TOR_SOCKS`'s default keeps working. Otherwise document that Safe-Browsing 503s closed (by design).
3. Vanguards: when single-onion is on, disable/skip `stiq-vanguards.service` (guards are unused by single-hop HS circuits) and reconcile the stale vanguards/ControlPort comments (`relay/deploy/torrc:48-51`, `stiq-vanguards.service:15-17`, stiq-up.sh `:82-83,1310-1311`).
4. Reconcile the reference `relay/deploy/torrc` with what stiq-up.sh actually emits; update both READMEs; extend `tor_defense_check.sh` to assert the mode flags + SocksPort 0 + all three HS dirs still present.
5. **`deploy/RUNBOOK_SINGLE_ONION.md`** — the verification + deploy procedure (executed later by Husam/main session over SSH, NOT by this agent):
   a. On the box, spin a THROWAWAY second instance with a fresh HS dir + `authorized_clients` + both mode flags → verify tor accepts the config and an auth-key-holding client can reach it while a keyless client cannot (**client-auth × single-onion compat gate** — no repo evidence this combination has been tested; if tor rejects it, ABORT the flip and fall back to "skip single-onion", client-auth is non-negotiable).
   b. Flip prod: run stiq-up.sh, `systemctl reload tor`, confirm `.onion` unchanged, v4 codes still gate access, dashboard + SSH onions reachable, measure before/after rendezvous latency from a dev client.
   c. Rollback: remove `stiq-base.conf`, reload tor (address unchanged, zero data loss).

**Acceptance:** `bash -n deploy/stiq-up.sh` clean; drop-in generation verified by running the generation function with a stubbed root dir if the script structure allows (or a dry-run flag); runbook complete; no Go/client changes.

### Phase C — S4 integration + verify (serial, orchestrator + 1 reviewer agent)

1. Cross-file one-liners the parallel slots deliberately left out:
   - Wire `maybePromptReliability()` into `App.tsx` after first successful connect (non-blocking, mirrors `requestNotificationPermission` at `App.tsx:2410`) — one-time nudge for aggressive OEMs.
2. Full verify in the worktree (needs node_modules junction — see coordination doc §Setup): `npx tsc --noEmit`, `npx jest` (baseline 2497 + new), lint.
3. One `code-reviewer` pass (Sonnet, high) over the full branch diff, focused on: dormancy/foregroundLock race windows, reattach failure fallbacks, no JS-surface drift, manifest correctness.
4. Commit per-slot commits already exist; squash-or-keep per Husam's preference; arm64 APK build from main checkout after merge (usual flow).
5. On-device measurement checklist (Husam): the §2 table scenarios, before/after.

---

## 4. Orchestration & token budget

```
Phase A (inline, ~0 agent tokens)
        │
        ▼
Phase B (ONE message, 4 parallel agents — file-disjoint)
  W1 Opus·high   W2 Opus·high   W3 Sonnet·high   W4 Sonnet·high
        │              │               │                │
        └──────────────┴───────┬───────┴────────────────┘
                               ▼
Phase C (serial): S4 wiring (inline) → verify (inline) → 1 reviewer agent → commit/finish
```

- **Concurrency:** max useful width is 4 — the slots are the natural file-disjoint partitions; more agents would share files and force barriers. W4 has zero overlap with W1–W3 (different top-level dirs).
- **Token efficiency:**
  - Research is DONE and embedded above — implementation agents are forbidden from re-exploring beyond owned files; each brief already carries the file:line receipts they need.
  - Agents return ≤40-line summaries, no file dumps.
  - Single review pass at the end instead of per-slot reviews; single verify pass (tsc/jest) instead of per-slot loops. No device loops (per standing "ship over exhaustive verification" directive).
  - Estimated spend: W1/W2 ~120–180k each (Opus), W3/W4 ~60–100k each (Sonnet), reviewer ~50k → **~500–700k total** for Phase B+C.
- **Models:** Opus only where the task is genuinely subtle (W1 multi-driver concurrency, W2 native lifecycle + AAR internals) per Husam's 2026-07-15 permission; Sonnet-high everywhere else per standing directive.
- **Commit strategy:** one commit per slot on this branch, each message prefixed `tor-ss(W#):`. No pushes until Phase C green. Watch for the shared-worktree index race (see coordination doc §Landmines).

## 5. Cross-slot contracts

- **C1:** W2 sets `DormantClientTimeout 86400` (dormancy branch of buildTorrc). W1 relies on explicit-signal-only dormancy; neither slot may reintroduce auto-dormancy.
- **C2:** W2's reattach emits only the existing `StiqTorStatus` kinds (final state `connected`). W1/TorManager need zero changes to benefit.
- **C3:** W3 exports `maybePromptReliability()` but does NOT touch `App.tsx`; Phase C wires the single call site.
- **C4:** `AndroidManifest.xml` is owned by S0, EXCEPT the `org.torproject.jni.TorService` `<service>` block which W2 may replace (subclass swap). W3 gets no manifest access (its permission landed in S0).
- **C5:** `foregroundLock.ts` is owned by W1; W2 must not add any cross-process ownership logic in Kotlin that bypasses it.

## 6. Risks & rollbacks

| Risk | Mitigation / rollback |
|---|---|
| Dormant FGS still killed by MIUI-class OEMs | Expected — W3's exemption + guidance is the ceiling; reattach (W2) makes the kill cheap. Rollback: `TOR_DORMANCY=false` (one line). |
| Reattach adopts a daemon with wrong bridge config | Config fingerprint gate → mismatch falls through to full restart. Rollback: `TOR_REATTACH=false` (one line). |
| Reattach PT port drift (new Controller port ≠ torrc's) | `SETCONF ClientTransportPlugin` over control socket on adopt; failure → full restart path. |
| Client-auth incompatible with NonAnonymousMode | Hard gate in runbook step (a) on a throwaway onion BEFORE prod flip; abort = keep 3-hop, client-auth wins. |
| `SocksPort 0` breaks a hidden SOCKS consumer | Only consumer found is Safe-Browsing (fails closed by design) — handled via `tor@stiq-client`. Runbook re-greps the box for 9050 connections before flip. |
| Dormancy starves the standing feed WS in background | Intended (emits are parked already, WorkManager syncs). Foreground never auto-dormants (C1). |
| tor-android AAR notification not overridable via resources | Subclass fallback is specced (W2 change 4). |
| Battery-exemption prompt = Play policy issue | N/A — sideloaded APK distribution. |

## 7. Deferred / rejected (recorded for future sessions)

- **Arti migration** — the real long-term fix (in-process restart, no Controller singleton limit, native dormancy API). `StiqArtiModule` scaffold exists, unregistered. Out of scope here; this plan keeps the JS surface Arti-compatible.
- **VpnService (Orbot model)** — rejected unless FGS + exemption proves insufficient on target devices; costs a permanent VPN key icon + consent dialog.
- **Full native-owned Tor lifecycle inversion** (service owns config, JS observes) — rejected: FGS already exists, dormancy + reattach close the gap at a fraction of the risk.
- **WAKE_LOCK during sync windows** — skipped; Doze gates network regardless, exemption is the operative lever.
- **Duress-wipe of Tor DataDirectory** (guards/consensus prove Tor usage; `AppRuntime.duressWipeTargets()` at `AppRuntime.ts:6319` skips it today) — flagged as a separate privacy decision for Husam, NOT part of this workstream.
