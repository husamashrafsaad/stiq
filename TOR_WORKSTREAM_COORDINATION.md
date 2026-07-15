# ⚠️ Tor Stability/Speed Workstream — READ BEFORE TOUCHING THESE FILES

**Owner branch:** `worktree-tor-stability-speed` (worktree at `.claude/worktrees/tor-stability-speed`)
**Status:** `DONE` — all slots (S0, W1–W4) + Phase C wiring landed on this branch (HEAD `a8c553c`). Verify: tsc 0 / jest 2515 pass / lint 0 new errors. One review pass applied (2 fixes: a control-monitor socket-leak on in-process reattach; dormancy best-effort-dispatch doc accuracy). Ready to merge to master. NOTE: the server single-onion flip is a separate, user-run step over SSH — see `deploy/RUNBOOK_SINGLE_ONION.md` (includes a hard client-auth × single-onion compat gate that ABORTS the flip if incompatible). The native Kotlin (W2/W3) is compile-validated at the post-merge APK build, not in this worktree.
**Full plan:** `TOR_STABILITY_SPEED_PLAN.md` (same branch)
**Contact:** this doc is the contract. If your task needs one of the claimed files, either wait for this branch to merge, rebase onto it, or confine your edit to regions listed as safe below.

## Why this exists

This workstream changes Tor lifecycle semantics app-wide (dormancy instead of teardown, daemon reattach, server single-onion). Parallel sessions have previously collided on these exact files (App.tsx is the #1 contention point in this repo; there was a shared-worktree index race on 2026-07-12 that swept files into another session's commit). This doc lists what is claimed and which invariants your feature must not break even if you never touch these files.

## Claimed files (do not edit on parallel branches until status = DONE)

**Client TS/JS**
- `client/src/config.ts` — `TOR_DORMANCY` flag block
- `client/App.tsx` — specifically: AppState handler (~lines 1229–1330), dormancy closures (~2303–2324), post-connect init area (~2400–2460). Other regions (feed wiring, relay callbacks ~1968–2290) are NOT edited by this workstream but are adjacent — expect line drift after merge.
- `client/src/tor/dormancy.ts`, `client/src/tor/foregroundLock.ts`
- `client/src/background/syncTask.ts`, `client/src/background/syncSchedule.ts`
- `client/src/app/screens/SettingsScreen.tsx` — CONNECTION section only (~lines 592–631)
- NEW: `client/src/app/screens/ReliabilitySheet.tsx`, `client/src/power/reliability.ts`

**Client native (Kotlin / Android)**
- `client/android/app/src/main/java/com/stiq/client/StiqTorModule.kt`
- `client/android/app/src/main/java/com/stiq/client/StiqSyncService.kt`
- `client/android/app/src/main/AndroidManifest.xml` (new permission + TorService `<service>` block may be replaced by a subclass entry)
- `client/android/app/src/main/res/values/strings.xml` (possible tor-android notification string overrides)
- `MainApplication.kt` (one new module registration), NEW `StiqPowerModule.kt`, possibly a new `TorService` subclass file

**Server / deploy**
- `deploy/stiq-up.sh`, `deploy/README.md`, NEW `deploy/RUNBOOK_SINGLE_ONION.md`
- `relay/deploy/torrc`, `relay/deploy/tor_defense_check.sh`, `relay/deploy/README.md`, `relay/deploy/stiq-vanguards.service`

**NOT touched (safe for you):** `TorManager.ts`, `torSocket.ts`, `RelayClient.ts`, `reconnectBackoff.ts`, `bridgeCache.ts`, `bridges.ts`, `ladder.ts`, `torSettings.ts`, `ConnectionSheet.tsx`, `MainActivity.kt`, all of `relay/*.go`, all of `issuer/`, `AppRuntime.ts`.

## Behavioral invariants that change (respect these even in unrelated features)

1. **Background no longer means Tor is dead.** Today the app tears Tor down 30s after backgrounding; after this merges, Tor goes DORMANT and stays alive indefinitely. Do NOT write code that assumes "app backgrounded ⇒ tor stopped / socket closed", and do NOT add new `manager.disconnect()` call sites on background/lifecycle paths — route any lifecycle need through `dormancy.ts` / `foregroundLock.ts`.
2. **`startTor()` may reattach instead of restart.** A call can now resolve in <1s by adopting an already-running daemon (no bootstrapping events, straight to `connected`). Don't assume a `starting→bootstrapping→connected` event sequence; `connected` may arrive first.
3. **The JS Tor surface is frozen** (`startTor/stopTor/newCircuit/setDormant/setActive/getHttpTunnelPort/getNetworkClass`, events `StiqTorStatus`/`StiqTorNetworkChange`). Do not add methods/events to `StiqTorModule` — the surface must stay Arti-swappable. New native power/OEM APIs go in `StiqPowerModule`, not the Tor module.
4. **Server tor gets `SocksPort 0`** (whole-instance single-onion). Anything new on the relay box that wants a Tor SOCKS client must use the `tor@stiq-client` instance (127.0.0.1:9050) — which only exists when Safe-Browsing is enabled — or bring its own. Do not re-add `SocksPort` to the main instance's torrc drop-ins.
5. **WorkManager background sync will adopt the dormant daemon** (ACTIVE→sync→DORMANT handshake in `foregroundLock.ts`) instead of building its own TorManager. If you touch background sync, preserve that handshake.
   **Scope — background sync is READ-ONLY INGEST. Wallet, mailbox and publish remain foreground-only.** Do not add writes to the background path on the assumption that "Tor is alive now, so anything can run." It is deliberately not a general-purpose "the app works in the background" capability, and the boundary is load-bearing: the client **cannot self-heal wallet state in the background**, so a wallet/mailbox failure there surfaces to the user later, out of context, and gets misattributed to the app.
6. **The FGS notification becomes neutral ("Stiq · connected", no "Tor", IMPORTANCE_MIN).** Don't add notifications that reference Tor.

## Setup notes for agents working in worktrees of this repo

- Worktrees lack `client/node_modules`. Junction the main checkout's before tsc/jest (PowerShell, from worktree root):
  `New-Item -ItemType Junction client\node_modules -Target D:\stiq\client\node_modules`
  Never run npm install/ci inside a worktree.
- Jest baseline at branch time: **2497** passing.

## Landmines (repo history — applies to everyone)

- The git stash stack is shared across all worktrees and live sessions — never bare `git stash`/`pop` (use WIP commits, or `git stash push -u -m "<tag>"` + `apply <sha>`).
- 2026-07-12: a shared-worktree index race swept one session's staged files into another session's deploy commit. If another session is committing near-simultaneously, verify `git status` immediately before `git commit`, and prefer `git commit -- <explicit paths>`.
- `AndroidManifest.xml` and `client/src/config.ts` are append-hotspots — if you must add a permission/flag on a parallel branch while this is in flight, add it at the TOP of the respective block to avoid same-anchor Edit conflicts.

## Merge/rebase guidance when this lands

- `App.tsx` merges: this branch rewrites the AppState background/foreground handler. If your branch touched adjacent App.tsx regions, rebase and re-run the dormancy jest suite (`dormancy`/`foregroundLock` test files) — a clean textual merge can still break the ownership handshake semantically.
- After merge, `TOR_DORMANCY=true` is the rollback switch for background behavior and `TOR_REATTACH` (in `StiqTorModule.kt`) for daemon adoption — flip those before reverting commits.
- Server-side: the single-onion flip deploys via `deploy/stiq-up.sh` re-run + `systemctl reload tor` — `.onion` address is unchanged; rollback = delete `stiq-base.conf` drop-in + reload. Coordinate any relay redeploy with `deploy/RUNBOOK_SINGLE_ONION.md`.
