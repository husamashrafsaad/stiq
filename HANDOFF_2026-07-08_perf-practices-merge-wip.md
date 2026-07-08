# Handoff — perf/practices merge + auth-gated-onion WIP integration (2026-07-08)

**Branch:** `claude/client-perf-code-practices-e44607` — **fast-forwarded into `master`**
**master HEAD:** `d22230b` — **NOT pushed to origin.**
**Gate:** `tsc` clean · `jest` **162 suites / 1409 tests** green · **release APK device-verified**
(R5CW41A60JP): launches clean across 10 rapid cold starts, 0 FATAL exceptions.

Device smoke-test also caught + fixed a **pre-existing** crash (`d22230b`, from Step 48, not
this session's work): `StiqSyncService` is a `HeadlessJsTaskService` with
`allowedInForeground=false` — but that flag makes RN's `startTask()` **throw** (not skip) when the
app is foregrounded, so WorkManager's periodic `SyncWorker` firing during a cold launch crashed the
process (`IllegalStateException: Tried to start task StiqBackgroundSync while in foreground`). Fixed
by catching it in `onStartCommand` → `stopSelf` + skip that one run (its intended behavior).

This handoff covers what now sits on `master` after three separate pieces of work were
reconciled: (A) a perf/practices overhaul, (B) an in-flight security audit that landed on
master while (A) was in progress, and (C) an "other session" Tor/onboarding WIP that had
been stashed. All three are now merged and verified together.

---

## 1. What is on master now

`master` history (newest first):
- `1dd6fe7` Integrate other-session WIP: auth-gated onion-community onboarding (**C**)
- `e9c70d3` / `cdc2069` Merge of the 3 perf waves into the security-audit master (**A**↔**B**)
- `a15d24f` / `3ca81e1` / `20720fe` perf/practices waves 1–3 (**A**)
- `2d49cc8` + the security-audit commits (**B**, already on master before this session's merge)

### A — Perf / practices (3 waves, device-validated)
Root cause of slow load: the splash was gated on the *entire* `runtime.init()`, whose first
snapshot synchronously `SELECT`+`JSON.parse`-ed the **whole uncapped SQLite event cache**
(reactions worst) behind the splash *and* the lock screen; plus the field build was the
`__DEV__` debug variant. 22 fixes across three waves, notably:
- **Startup:** notification-permission no longer awaited before init; SQLCipher store opened
  concurrently with settings; per-slot secure reads batched via native `multiGet`; first
  snapshot lock-gated + deferred off the splash; posts-first feed with a follow-up scoring pass;
  bounded SQLite retention (kind-7 cap 8000, timeline 3000, DM/state/replaceable exempt).
- **Correctness:** blind-token wallet in-memory-first race fix; relay-ingest structural
  validation + per-frame try/catch; composer double-publish guard; `BackHandler` (there was
  none — hardware back exited the app instead of closing overlays).
- **Robustness/hygiene:** reconnect jitter; `AbortController` on bridge fetches; cooperative
  store flush; local-only ring logger + global error/rejection hooks; ErrorBoundary
  `componentDidCatch` + nested boundaries; a11y labels; ESLint gates; validated **release build**.
- **Device (release build, Samsung R5CW41A60JP):** cold start **147–193 ms** (was 234–534 ms
  debug), no R8 crash, hardware-back closes overlays, **0.29 % scroll jank**, live DM E2E OK,
  and the Android-15 "debuggable" compatibility dialog gone (non-debuggable build).

### B — Security audit (already on master; preserved through the merge)
Per-account (slot) siloing of wallet/outbox/groups/spaces; blind-token **issuer-key domain
separation** (`walletKeyFingerprint` / `reconcileKey`); Tor v3 onion **client-auth reach**
("lever 2": `getActiveOnionAuth`/`deriveOnionAuth`/`setActiveOnionAuth`). See
`SECURITY_AUDIT_2026-07-08.md` / `SECURITY_AUDIT_AND_SILOING_HANDOFF.md`.

### C — Auth-gated onion onboarding (the integrated WIP)
Joining a **new/additional community whose relay is behind a Tor v3 client-auth onion** needs
the daemon (re)started with that join code's onion credential *before* the credential-mailbox
socket can reach it (Tor reads `ClientOnionAuthDir` only at startup). Adds:
- `TorManager.isOnionAuthActive()` / `configuredOnionAuth` / `sameOnionAuth` — distinguishes
  "Tor connected" from "started with THIS onion's key".
- `App.tsx` onboarding onion-auth **override** (`onboardingOnionAuth`, wins over
  `getActiveOnionAuth()` while an exchange is pending) + **release/restore** lifecycle
  (drop on enroll-complete; restore active community + reconnect on cancel) + **restart-with-
  join-key** in the exchange path.
- `exchange.ts` `onRetry` → NEWNYM circuit rotation before socket retries.
- `deploy/stiq-up.sh`: `RELAY_AUTH_DIR` ordering fix + explicit `systemctl restart` so a redeploy
  actually reloads a rotated onion-auth key.
- `issuer/organizer-server.mjs`: `/api/invites` rebuilds **UNUSED** join codes from live config so
  a key/onion rotation can't strand a valid unused invite.

---

## 2. How the merge was reconciled (the risky part)

Merging A into B produced **5 real conflicts** in security-critical files; each was resolved to
preserve **both** intents (verified by the union of both sides' tests, which now all pass):
- **`wallet.ts`** — my in-memory-first race fix now *carries* the audit's issuer-key
  reconciliation. `hydrate()` and `setKeyFingerprint()` run `reconcileKey`; `clear()` wipes the
  fp stamp and re-stamps on same-key redraw. Both the concurrency-regression test and all
  key-siloing tests (incl. late-`setKeyFingerprint` binding and clear-then-redraw) pass.
- **`bridgeFetch.ts`** — my `AbortController` `moatPost` kept, under the audit's `frontedOnly`
  anonymity gate (audit #50).
- **`AppRuntime.ts`** — my deferred snapshot + concurrent store-open + `multiGet` batching kept;
  `loadJoinedGroups` re-keyed `cid`→`slotId` so the audit's per-account siloing is not reverted
  (verified my batched reads hit the same per-slot keys the M3 wipe test seeds).
- **`AppRuntime.test.ts` / `bridgeFetch.test.ts`** — union of both sides' suites.

The WIP (C) then **applied with zero textual conflicts** onto the merged tree and was verified
semantically (tsc clean; full jest; a 3-agent adversarial review returned **SAFE** on onion-auth
flow correctness and on regression-vs-new-design). The WIP's two `console.info` transport traces
were re-routed through the Wave-1 `log` facade (dev-console + bounded ring) so they don't spam
release logs — the one "integrate into the new design" adjustment.

---

## 3. Open follow-ups (NOT blockers; found during review)

1. **~~`handleSwitchCommunity` daemon restart~~ — FIXED (`0c1ee3e`).**
   `App.tsx` now has `reconnectActiveRelayRef`: on a community/identity switch or community removal,
   if `manager.isOnionAuthActive(getActiveOnionAuth())` is false for the now-active community it
   restarts the daemon (disconnect + single-flight `runCascade`) so Tor loads that community's onion
   client-auth key, and the relay comes up on the new URL via the Tor-connected → `startRelay` path.
   When the credential is already loaded (or the onion is public) it defers to `forceRelayReconnectRef`
   (a plain socket bounce — unchanged). The network-change path still uses `forceRelayReconnectRef`.
2. **~~`TorManager.setOnionAuth()` / `onionAuthOverride` dead code~~ — REMOVED (`0c1ee3e`).**
   The setter, the field, and its dead `connect()` branch are gone; the live path is
   `options.resolveOnionAuth` (the `App.tsx` closure).
3. **16 KB page-alignment (deferred by owner earlier this session).** 13/18 native libs are 4 KB.
   From-source libs (op-sqlite + STL) need `-Wl,-z,max-page-size=16384`; the 8 RN-0.76.5 prebuilts
   need a React Native → 0.77.3 upgrade. Not mandatory at targetSdk 34 + sideloaded. Full plan and
   measurements in memory `stiq-16kb-alignment`; NDK r27c is already installed locally.
4. **Deferred structural work (perf):** `AppRuntime` god-object split + per-slice
   `useSyncExternalStore` subscriptions + `MainScreen` decomposition — the durable fix for the
   whole-tree-re-render lag class. Multi-week; intentionally not attempted this round.

---

## 4. Git state / stashes

- `master` = `0c1ee3e` (+ docs commits), working tree clean, **not pushed**.
- The integrated onboarding/Tor stash was **dropped** after it landed in `1dd6fe7`.
- **4 older, unrelated stashes remain untouched** (`97126fb` emoji/types, NIP-29/77 revert,
  pre-merge patches, Step 40 invite codes) — pre-existing, not part of this session.

## 5. Suggested device re-test (release build) before relying on this
- Cold-start TTI + hardware-back + scroll (perf waves) — already validated once; re-confirm on the
  merged build.
- **Auth-gated onion onboarding (the WIP):** fresh join of an auth-gated community; "join another
  community" into a *second* auth-gated onion while the first stays reachable; cancel mid-exchange
  and confirm the daemon returns to the active community's credential; enroll-complete and confirm
  no stale override on the next normal reconnect.
- Wallet under key rotation (domain-sep): post after a posting-key change → stale tokens discarded,
  fresh draw succeeds (no bricked posting).
