# Tor Stability/Speed — Hardening Audit (2026-07-15)

**Scope:** adversarial hardening of the W1–W4 workstream (branch `worktree-tor-stability-speed` @5418485) across **client / relay / organizer**.
**Method:** 5 Sonnet investigators (client-ts, client-native, relay, organizer, cross-cutting) → 26 findings → 1 Fable director (dedup/triage/rank/research) → 2 Opus deep-verifiers on the escalated 5 (refute-first + exact patch design).
**Companion docs:** `TOR_STABILITY_SPEED_PLAN.md`, `TOR_STABILITY_SPEED_HANDOFF.md`, `TOR_WORKSTREAM_COORDINATION.md`.

## Verdict: `material-gaps` — do not flip the server, do not ship an APK, until the P1s land

**No P0 survives verification.** 24 of 26 findings kept (org-1 and X6 dedup into F2). The three things that actually gate progress:

| Gate | Blockers |
|---|---|
| **Server single-onion flip** | F1, F6, **the 9050 ordering wedge (new)** |
| **APK build** | TS-1+TS-2 (same commit), then the P2 Kotlin batch |
| **Confidence at all** | Native Kotlin has never been compiled; the client-auth × single-onion compat gate has never been run against a real tor |

## What verification changed (why the escalation paid for itself)

**1. The headline P0 was refuted.** The director research-confirmed `TOR-NATIVE-1` as a true P0: targetSdk 34 + `foregroundServiceType=dataSync` + no `onTimeout` override ⇒ Android caps "indefinite dormancy" at ~6h then crash-kills `:tor`. **The platform premise is wrong.** The dataSync 6h/24h budget and `Service.onTimeout(int,int)` are **Android 15 / API 35**, and are gated on the app **targeting** 35+ — not on the device's OS level. API 34 added a timeout for `shortService` only. This app targets 34 (`client/android/build.gradle:6`), so it is exempt even on Android 15/16 devices. The trigger never fires.

> **Residue (real, P3):** a pure targetSdk-gated landmine with no guard, and `compileSdk` is already 35. Normally Play's target-API mandate forces the bump — but STIQ ships sideloaded per-ABI APKs, so the bump would only ever come from a deliberate one-line edit. **Fix = a build-time tripwire**, not the escalated `onTimeout` redesign (which would be dead code today, and every documented `onTimeout` remedy ends in stopping the daemon — exactly what dormancy exists to avoid). If dormancy metrics ever show ~6h Tor deaths on Android 15, re-check targetSdk first — but the likelier culprit at that horizon is the OEM killers W3 already targets.

**2. A live booby-trap nobody filed.** While designing F1's patch, the server Opus found an **independent, unfiled defect that is reachable today, unpatched**:

Step 8c's `tor@stiq-client` teardown (`stiq-up.sh:967-974`) runs **after** the step-8 restart (`:873`). With `stiq-base.conf` removed, the main instance reverts to tor's compiled-in `SocksPort 9050` default — which `tor@stiq-client` still holds → *Address already in use* → restart returns non-zero → `set -e` aborts **with every onion down** (relay + dashboard + SSH-recovery), before `:972` ever runs to free the port. Self-perpetuating: every retry dies at the same line; only a manual `systemctl disable --now tor@stiq-client` unwedges it.

> This sits on the **documented rollback path** (`RUNBOOK Part (c)` → `stiq-up.sh --no-single-onion`) of any Safe-Browsing box — i.e. **the escape hatch is booby-trapped on exactly the boxes most likely to need it**, and F1's auto-degrade would re-enter the same trap. The rule to encode: acquire-after-release (flip ON) is safe; release-after-acquire (flip OFF) is not. Fix = release 9050 *before* the restart.

**3. Severities corrected, mostly down.** `TOR-NATIVE-2` P1→P2, `TS-1` P1→P2, `TOR-NATIVE-3/4` P1→P2, `TS-3` P1→P2, `F5` P1→P2, `F4`/`org-2`/`org-4` →P3. `X3` was **partially wrong as filed**: dismissal *is* persisted (`App.tsx:2510`), so the nudge fires once per install, not "every cold launch" — only the pre-enrollment context-free double-dialog is real (P3).

## Confirmed findings, ranked

### P1 — blocks the flip

**F1 — compat gate unenforced + unconditional restart** (`deploy/stiq-up.sh:69,89,655-682,868-873`) · *partial*
Both `RELAY_ONION_AUTH` and `RELAY_SINGLE_ONION` default 1; only prose defers to the runbook (30 `RELAY_SINGLE_ONION` sites, none consults a gate). `:868-872` is warn-only, then `:873` restarts **regardless** of whether verify-config passed.
*Narrowed:* the "stale hostname masks it as healthy" leg is **not** reachable for a hard verify failure — `set -euo pipefail` + a rejected config ⇒ restart returns non-zero and the script dies at `:873`, never reaching the hostname wait. The damage is an **outage**, not silence. (The hostname wait *is* a real mask in the narrower "restart returns 0, tor degrades after" case — that's what the `is-active` gate is for.) Silent-auth-conflict leg: no supporting code; speculative.
*Fix:* 4-stage ladder — strip PoW → **move-then-verify** `stiq-base.conf` (so a failure that isn't single-onion's fault leaves the drop-in byte-identical) → auto-degrade `RELAY_SINGLE_ONION=0` encoding **"client-auth wins"** → **`die` before `restart`** → `systemctl is-active` gate. Degrade by mutating `RELAY_SINGLE_ONION` (not a new flag) so all 3 downstream consumers compose for free.
*Risk:* **MEDIUM-HIGH** — edits the single most load-bearing line in the installer; a bug bricks every deploy. Repo has **zero shell-test infra**. Mitigating: die-before-restart is strictly *more* conservative than today; auto-degrade fires only when tor itself rejects the config.

**F6 — single-onion choice not persisted** (`stiq-up.sh:89`) · *confirmed*
`${RELAY_SINGLE_ONION:-1}` collapses "unset" and "explicitly 1"; nothing reads on-disk state. A deliberate `--no-single-onion` lives one invocation, and the next routine re-run silently re-flips — while README:17-18 frames re-runs as unconditionally safe.
*The filed rhetoric is false and must not reach the commit message:* "unlike every other durable installer state" — **no** installer flag is persisted (`RELAY_ONION_AUTH`, `DASHBOARD_ONION`, `PUSH_WATCHER`, `TOKEN_DOMAIN_SEP`, `STIQ_VANGUARDS` are all per-invocation). What's persisted is *key material*. The defensible framing: **it is the only default-ON flag whose OFF state the repo itself advertises as a rollback lever**, so it's the only one where a silent re-default un-does a documented recovery action. Others fail safe; this one doesn't — the *reason* for the opt-out is a property of the **box**, not the invocation.
*Wider than filed:* a plain re-run of a `--no-single-onion STIQ_VANGUARDS=1` box also silently tears down vanguards (`:1525-1529`) without even a warn.
*Fix:* capture `SINGLE_ONION_EXPLICIT` intent → resolve against `/var/lib/stiq/single_onion.choice` → **persist the effective mode after the hostname wait succeeds** (placement is the whole point: downstream of F1's auto-degrade, the restart and the is-active gate, so it records what tor is *actually running*, never what was merely requested). Add a symmetric `--single-onion` override. **Must ship with F1** — one file, one shared state dir, one shared variable; splitting them ships an auto-degrade that silently re-arms every run.

**TS-2 — ownership leaked on early return/throw** (`syncTask.ts:97` vs try/finally at `:211`/`:329`) · *confirmed, not escalated (fix obvious)*
Claim at `:97` precedes the try; the early return (`:126-128`) and throwable `createEncryptedEventStore` (`:148-151`) both leak it ⇒ `backgroundSyncActive` stuck true for the session ⇒ **every** later resume eats the full 10s stall and widens TS-1. **Must ship in the same commit as TS-1.**

### P2 — before/with the APK

**TS-1 — no abort checkpoint in the EOSE drain** (`syncTask.ts:297-318`) · *partial*
Mechanism confirmed exactly as filed: drain resolves only on `onSynced`/close/`remaining()-2s` (~83s); no abort check after `:219`; `waitForBackgroundSyncRelease` gives up at 10s and `doResume()→startRelay()` opens a second writer on the same `stiq-cache-<cid>__<slot>.db`.
*Narrowed — no corruption is reachable:* op-sqlite mints an **independent connection per `open()`**, two SQLCipher connections on one file is supported, and `flushPendingIngest` catches `SQLITE_BUSY` and retries per-event. Honest impact = **silently dropped events** (permanent, since incremental `since` derives from what landed) + divergent per-instance RAM mirrors + resume churn. Two open *handles* is by design on the T4 adopt path; what this race adds is two concurrent **writers**.
*Nastier unnamed leg:* on the **non-adopt** path (sync cold-started its own daemon) the finally calls `manager.disconnect()` → tears down the daemon the foreground resumed onto 70s earlier. Pre-existing; same fix closes it.
*Fix:* funnel every drain exit through one idempotent `done()`; add a 500ms abort poll (`ABORT_POLL_MS`, set 0 to revert byte-identically). **Do not gate on `TOR_DORMANCY`** — the race predates dormancy on the cold-start path, so gating would leave the flag-off rollback broken. Harden the re-dormant guard at `:341` (`exit()` calls `torActive()` *then* `requestBackgroundSyncAbort()`, so the abort request is the unambiguous signal; `foregroundOwnsTorNow()` depends on undocumented listener registration order).

**TOR-NATIVE-2 — dead-man's switch pins tor to the FGS-less main process** (`StiqTorModule.kt:1343`) · *confirmed*
`__OwningControllerProcess ${myPid}` is written **only** in `buildTorrc()` (one occurrence repo-wide; no SETCONF, no TAKEOWNERSHIP); `tryReattach` never touches it. True system property: **the `:tor` daemon's lifetime is capped at main-process lifetime + ~15s, regardless of the `:tor` FGS or `stopWithTask=false`.** The W2 stickiness work buys nothing past ~15s once the main process dies.
*Framing correction:* reattach doesn't *cause* the self-kill — the daemon is doomed the moment the main process dies; reattach adopts a corpse-in-waiting and reports `connected` over it. That's why it can't be fixed on the detection side (the `:513` liveness check genuinely passes at that instant). Rarer inverse leg: **pid reuse** means the switch never fires and the orphan lingers — the exact privacy property the line exists to enforce.
*Fix:* step 0 in `tryReattach` — read a persisted `owner_pid`; if it equals `myPid` behave identically (the dominant path stays byte-identical); else `SETCONF __OwningControllerProcess=<myPid>` and fall through to full restart on any non-250. **Unverified premise:** SETCONF acceptance of this option on the bundled tor 0.4.8.22 is reasoned from control-spec, not run — so a non-250 must be treated as a normal reattach miss. Do **not** use TAKEOWNERSHIP (reproduces the same cap for the same reason, no gain). Pairs with TOR-NATIVE-5 — the step-0 SETCONF doubles as the synchronous direct-mode probe it's missing.

**Others (fixes specified, all straightforward):** `TOR-NATIVE-3` close `localSock` in the superseded branch (`:349`, 1-line) · `TOR-NATIVE-4` serialize `activeServiceConnection` onto the main-thread Handler · `TOR-NATIVE-5` checked-reply `SIGNAL ACTIVE` for direct-mode reattach · `TOR-NATIVE-6` hoist `ptController` to a companion object · `TS-3` `backgroundSyncOwnsTorNow()` guard in `enter()` · `TS-4` same guard on the `StiqTorNetworkChange` live path · `TS-5` clear `backgroundGraceTimer` before reassigning (both branches) · `F3` live-state probe (`ss :9050` must be empty + GETINFO) in `tor_defense_check.sh` · `F2` `relay_ws.txt` + `resolveRelayWs(env→file→onion)` + drop the hardcoded legacy `.onion` fallback (`organizer-server.mjs:111`) + one isOnion-branch test · `F5` Safe-Browsing SSH-reprovision warning · `X2` correct HANDOFF §7 (S0/W2 need a **rebuild** to revert — neither flag gates them) · `X4`/`X5` extract + cover the dormancy orchestration and `computeConfigFingerprint`.

### P3 — doc/backlog
`TOR-NATIVE-1` gradle tripwire · `X3` gate the nudge on enrollment · `F4` by-hand rollback: add the `ss :9050` recheck, and **recommend restart over reload** (reload does not reliably un-apply `SocksPort`/`SingleHopMode`) · `org-2` pre-flight greps both `/opt/stiq` **and** `/opt/stiq-organizer`, drop the stderr swallow · `org-3` reword invariant #5 → "background sync is read-only ingest; wallet/mailbox/publish remain foreground-only" · `org-4` organizer `/health` + dashboard pill.

## Cross-level risks

- **Shared FGS budget:** `StiqTorService` and `StiqSyncService` both declare `dataSync`. Moot at targetSdk 34, but if 35 ever lands, a dormant daemon burning the budget starves push/WorkManager promotions — Tor and notifications degrade each other hours apart.
- **Main-process kill is server-invisible:** TOR-NATIVE-2's symptom on the relay is a clean disconnect ~15s later, indistinguishable from churn; client-side it converts every swipe-away into a cold re-bootstrap — **erasing the single-onion flip's RTT gains for exactly the reopen path being optimized.**
- **A broken flip reads as censorship:** if F1/F6 fail on the existing box, all clients lose the onion at once and the reconnect ladder escalates through bridges/snowflake fleet-wide — burning capacity and masking the real (server-config) cause.
- **Fingerprint × v4 rotation:** the reattach fingerprint bakes in the onion-auth host set (`:1099-1104`). A server-side auth rotation that changes key material while the JS layer feeds the same `onionHost` strings ⇒ reattach adopts a daemon with **stale auth** and members go dark under a `connected` status.
- **Organizer sits on the flip box but outside every automated check:** post-flip the defense check passes while enrollment/draws are dead if `RELAY_WS` is lost — and org-3 confirms the client cannot self-heal wallet state in the background, so it'll be misattributed to the app.
- **Don't let post-flip testing certify the races:** single-onion halves rendezvous latency, **narrowing** the TS-1/TS-4 windows in testing while leaving them fully present for bridged/censored users.

## Coverage gaps (what is still unverified)

1. **Native Kotlin has never been compiled** — all of W2/W3 is unverified by any compiler until the post-merge APK build.
2. **The client-auth × single-onion compat gate has never been run against a real tor** — the single empirical question W4 hinges on; everything server-side is still theory.
3. **No ≥6h dormancy soak** on API 34+; Android 15's tightening never examined.
4. **None of the plan's §2 targets measured** — bg→fg <1s, swipe→reopen <3s (**architecturally unmeetable until TOR-NATIVE-2 lands**), post RTT −30–50%, deep-sleep survival.
5. **OEM matrix untested** — `classifyOem` covers 8 families, zero real devices; Xiaomi frequently auto-denies the battery exemption.
6. **WorkManager adopt path never run on-device** — that the headless task shares the process (so `adoptableDormantDaemon` is non-null) is asserted, not observed.
7. **tor 0.4.8.22 SETCONF semantics unverified** for `__OwningControllerProcess` and `DormantClientTimeout`/`DormantCanceledByStartup` × `SIGNAL DORMANT`.
8. **Organizer isOnion/SOCKS branch has 0% test coverage**; a live `/opt/stiq-organizer` box (if one exists) never inspected.
9. **The neutral-notification claim was never audited end-to-end** — `strings.xml`, channel name, Settings/Reliability copy not re-checked for "Tor" leakage.
10. iOS unexamined; the frozen surface's Arti-swappability is unvalidated against the new dormancy/reattach semantics.

## Apply order

1. **F1 + F6 + the 9050 ordering release** — one `stiq-up.sh` commit. **Nobody runs `stiq-up.sh` on the existing box before this lands.**
2. **TS-2 + TS-1** — one `syncTask.ts` commit.
3. **F3** (+ X6's functional post-flip probe) — land *before* the flip so verification means something.
4. **F2** (absorbs org-1/X6) — before the flip.
5. **X2** — before merge, so the rollback story is honest.
6. Kotlin P2 batch: TOR-NATIVE-2 (+5 together), 3, 4, 6.
7. TS-3, TS-4, TS-5; then X4/X5 (extract + test) with the TS fixes so each race gets a regression lock.
8. P3s: TOR-NATIVE-1 tripwire, X3, F4, org-2, org-3, org-4.
