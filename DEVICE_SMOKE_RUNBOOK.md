# STIQ Device / Relay Smoke-Test Runbook

**Scope.** Hand-executable sign-off procedure for the four device-gated verification subtasks of the STIQ
implementation program that cannot run in CI (no physical phone, no live relay in the build environment):

| Subtask | Item | Flag under test | Plan lines |
|---|---|---|---|
| **T2-S7** | Guided auto-escalating transport ladder | `GUIDED_AUTO_LADDER` | 774–826 |
| **T4-S4** | Tor dormancy vs. force-kill (before/after timing) | `TOR_DORMANCY` | 979–1033 |
| **T12-S7** | Machine-readable reject vocabulary (calm copy + retry decision) | `TRUST_RELAY_REJECT_CODES` + relay `RejectCodesVersion=3` | 2150–2205 |
| **T14-S6** | Snowflake + WebTunnel bootstrap + seeded-bridge path | `COMMUNITY_SEEDED_BRIDGES` | 2424–2476 |

Spec source of truth: `D:\stiq\.claude\worktrees\eloquent-vaughan-6f62bb\STIQ_IMPLEMENTATION_PLAN_2026-07-10.md`.
This document is a runbook only — it does not change behavior; it tells the maintainer exactly what to
build, install, tap, and grep, and what counts as a pass.

---

## 0. What is already gate-verified in CI (do NOT re-litigate on-device)

The static gate is green in the repo and is a **precondition**, not part of the device sign-off:

- **`npm run typecheck`** (tsc) — clean.
- **`npm test`** (jest) — clean, including the new/extended suites named per item below
  (`ladder.test.ts`, `nativeBackend.test.ts`, `bridgeCache.test.ts`, `connection.test.ts`,
  `dormancy.test.ts`, `bridges.test.ts`, `rejection.test.ts`, `rejectionMessages.test.ts`,
  `capabilities.test.ts`, `optimistic.test.ts`, `transportContract.test.ts`, `join.test.ts`).
- **`go build ./...` / `go test ./...`** (relay) — clean; `relay/internal/policy/membership.go` pins
  `const RejectCodesVersion = 3` and `capabilities_test.go` asserts it is advertised.

**Only the on-device / on-relay behavior below remains to be signed off.** The commands in each item
re-run `verify-deps`/`typecheck`/`test`/`go test` as a fast-fail sanity check before you burn an APK, but
if CI is green those will pass; the real work is steps 3+ of each item.

---

## 1. One-time environment setup (do this once, before any item)

### 1.1 Build gotchas from `client/CLAUDE.md` — read before every build

1. **Never `npm install` / `npm dedupe` in a worktree.** The worktree has no `client/node_modules`;
   npm-installing here trips the `@noble/hashes` v1/v2 trap (hoists v2 over the pinned v1.8.0 → blind-RSA
   enrollment dies at runtime in Hermes in an APK that otherwise "builds"). **Junction the main checkout's
   `node_modules` in instead:**

   ```powershell
   # PowerShell, once per worktree — links main checkout's deps into this worktree
   cmd /c mklink /J "D:\stiq\.claude\worktrees\elegant-swirles-ce225b\client\node_modules" "D:\stiq\client\node_modules"
   ```

2. **Always run `verify-deps` first and require it to pass** (prints the blind-RSA sub-paths OK line and
   exits 0). It is the hard gate against dep drift.

3. **Install the arm64 split, not the fat/universal APK.** Per-ABI splits are on; ship
   `app-arm64-v8a-debug.apk` to any modern phone. `app-universal-debug.apk` is CI-only.

4. **`JAVA_HOME` must be a JDK 17** (Android Studio's JBR works):
   - git-bash: `export JAVA_HOME="/c/Program Files/Android/Android Studio/jbr"`
   - PowerShell: `$env:JAVA_HOME="C:\Program Files\Android\Android Studio\jbr"`

5. **Debug build only.** `assembleDebug` embeds the JS bundle (`bundleInDebug=true`), so it is Metro-less
   and installable standalone. The **release** variant is NOT smoke-tested — do not use it for field builds.

### 1.2 The canonical build recipe (referenced as **BUILD** below)

Run from the worktree root `D:\stiq\.claude\worktrees\elegant-swirles-ce225b`:

```sh
# 1) sanity gate (fast-fail before a 10-min gradle build)
cd client && npm run verify-deps          # MUST print "✓ … resolves the blind-RSA sub-paths"
npm run typecheck && npm test             # green (CI already proves this)

# 2) build the arm64 debug APK (JAVA_HOME = JDK17, see 1.1.4)
cd android && ./gradlew assembleDebug     # gradlew.bat on cmd; ./gradlew from git-bash/PowerShell

# 3) install the slim arm64 split on the physical phone
adb install -r app/build/outputs/apk/debug/app-arm64-v8a-debug.apk
#   if plain -r errors on this device, use:  adb install -d -r  … (downgrade allowed)
```

A **flag flip** = edit `client/src/config.ts`, change the one `export const … = false as boolean;` to
`true as boolean;` (or vice-versa), then re-run **BUILD** from step 2 (no need to re-run tests for the flip;
they are branch-agnostic because of the `as boolean` cast). **Rollback for every item = flip the same const
back to its committed default and rebuild.** All four flags must be at their committed default (dark) in any
tree you commit — see each item's Rollback.

### 1.3 Device prep

- One physical arm64 phone, USB-debugging on, `adb devices` shows it. For T4 use a **designated low-end
  phone** (the timing win must be shown on weak hardware).
- Keep a second terminal open for `adb logcat`. Clear the buffer before each run with `adb logcat -c`.
- Have a working **join code** for a live community whose relay you control (for T12/T14 you need to
  reach a relay you can reconfigure).

---

## 2. T2-S7 — Guided auto-escalating transport ladder

**Goal of the on-device check:** prove (a) with the flag OFF the connect/onboarding UX is byte-identical to
master, and (b) with the flag ON the guided ladder escalates direct → obfs4 → fetched-bridges under real
network blocking, remembers the winning rung per network class, and keeps the presets as an Advanced escape
hatch — with no new permission prompt and no stacked Tor starts.

### 2.1 Flag matrix (two APKs from the same tree)

| APK | `GUIDED_AUTO_LADDER` | other flags |
|---|---|---|
| **A (OFF / regression)** | `false` (committed default) | all others at committed default |
| **B (ON)** | `true` | all others at committed default |

No relay/organizer flip is required — T2 is client-only (`go test` N/A).

### 2.2 APK A — flag-OFF regression

1. **BUILD** (§1.2) straight off the committed tree (flag already `false`), install.
2. On an **open network**, cold-launch and onboard/relaunch. Confirm the connect + onboarding UI match
   current master exactly: **presets are primary**, the Tor summary text is unchanged, the ~20s slow
   fallback behaves as today.
3. Open the ConnectionSheet: preset-first layout, no "guided status" block. This is the "no regression when
   dark" evidence.

### 2.3 APK B — flag-ON guided ladder

Flip `GUIDED_AUTO_LADDER = true`, **BUILD**, reinstall. Run these on-device:

1. **Open network → direct rung.** Cold-launch. The direct rung connects fast; the phase line reads
   **"Connecting directly through Tor · N%"**.
2. **Force direct blocked → escalation.** Block direct Tor (enable an inbound-filtering VPN, or use a
   censored test SIM / airplane-toggle trick). The **outer hard ceiling** must fire within
   `rung.hardCeilingMs + grace` with visible plain-language copy:
   - **"…is taking too long"** → **"Switching to a harder-to-block path…"** → the **obfs4-bundled** rung
     connects; and if obfs4 is also blocked, **"Fetching fresh bridges and connecting"** → the
     fetched-bridges / webtunnel rung.
3. **Per-network-class memory.** After a successful connect on **wifi**, kill + relaunch on the **same wifi**
   → warm reconnect **skips the cold walk** (visibly faster, jumps to the winning rung). Toggle to
   **cellular** → distinct class memory (its own cold walk or its own cached set); back to wifi → the wifi
   set is reused.
4. **Never-connect exhaustion.** Block everything → the ladder walks all rungs, shows the
   **"Still trying every path…"** exhausted state, and auto-restarts (`scheduleRetry`) — **no silent
   infinite spinner**.
5. **Escape hatch.** Open ConnectionSheet → **guided status primary, presets under "Advanced"**. Select
   **"reach"** → `connectByMode` routes to **Snowflake** and connects (proves Snowflake stays reachable
   pre-T14).

### 2.4 logcat markers

```sh
adb logcat -c
# single Tor bind per rung (no stacked half-open starts; teardown barrier respected):
adb logcat StiqTor:I *:S
#   → expect ONE "stopTor() called" + one bind per rung transition, never two concurrent binds
# privacy — confirm NO fine-location request and network-class read is transport-type only:
adb logcat | grep -iE "ACCESS_FINE_LOCATION|getNetworkClass"
#   → getNetworkClass must only ever yield wifi|cellular|ethernet|vpn|other|unknown (never a location
#     prompt). 'unknown' is the expected privacy-safe fallback when there is no active network / the
#     capabilities are unreadable (e.g. a transient window during a wifi↔cellular toggle) — the code's
#     documented domain (nativeBackend.ts, StiqTorModule.kt) is these SIX values; 'unknown' is NOT a failure.
```

### 2.5 Pass criteria

- Flag-OFF APK A: onboarding + reconnect + ConnectionSheet identical to master (preset-first, Tor summary
  text, 20s slow).
- Flag-ON APK B: all five on-device behaviors in §2.3 pass; escalation copy is plain-language; per-class
  memory demonstrably shortens repeat connects.
- No stacked half-open Tor starts (§2.4: one bind per rung).
- **No new runtime permission prompt** (network-class read is transport-type only; no `ACCESS_FINE_LOCATION`).

### 2.6 Rollback

Set `GUIDED_AUTO_LADDER = false as boolean` in `client/src/config.ts` (committed default) and rebuild. The
const is read by all three surfaces (App.tsx, ConnectionSheet, OnboardingScreen) — there are no sub-flags, so
flipping the one const fully restores preset-driven connect.

---

## 3. T4-S4 — Tor dormancy vs. force-kill (before/after timing on a low-end phone)

**Goal of the on-device check:** quantify median **cold-start-to-usable** and **resume-to-usable** with the
flag OFF (today's force-kill + 12s teardown barrier) vs. flag ON (SIGNAL DORMANT/ACTIVE), on the **same
low-end device**, and prove the flag-ON path has zero `hs_circuitmap` aborts and still fully tears down Tor on
community-switch / duress.

### 3.1 Flag matrix (two APKs, same low-end device)

| APK | `TOR_DORMANCY` | purpose |
|---|---|---|
| **BASELINE** | `false` (committed default) | force-kill lifecycle numbers |
| **DORMANT** | `true` | dormancy lifecycle numbers |

Client-only; no relay flip. The `[T4-METRIC]` timing marker is a `console.log` in `App.tsx` (present in the
tree) gated on the **`T4_METRIC`** config flag, committed default OFF. It is intentionally NOT `__DEV__`-gated:
STIQ's `bundleInDebug=true` debug APK bundles with `--dev false` (RN plugin, `debuggableVariants=[]`), so
`__DEV__` is **false** on-device and a `__DEV__` gate would be dead-code-eliminated. **For BOTH timing APKs
(BASELINE and DORMANT), also set `T4_METRIC = true as boolean` in `client/src/config.ts` alongside the
`TOR_DORMANCY` flip**, then flip both back to their committed defaults before committing.

### 3.2 The metric marker and capture

The marker is emitted on the first relay `onSynced` after each (re)connect:

```
[T4-METRIC] usable dt=<ms> path=<cold|resume> flag=<true|false>
```

Capture it (T4-S4 step 2 defines `client/scripts/measure-tor-usable.sh`; if that helper is not yet in the
tree, run the two lines it wraps directly):

```sh
adb logcat -c
adb logcat | grep --line-buffered '\[T4-METRIC\]'
#   record the dt for each cold/resume event; take the MEDIAN of 5 runs per scenario
```

### 3.3 BASELINE measurement (`TOR_DORMANCY=false`)

1. **BUILD** off the committed tree (flag already `false`), install on the low-end phone.
2. **COLD:** `adb shell am force-stop com.stiq.client`, relaunch, record the first
   `[T4-METRIC] … path=cold`. Repeat **5×**, take the median.
3. **RESUME-KILL:** with the app enrolled + connected, background it **>35s** (past the 30s grace) then
   resume; record `path=resume`. Repeat **5×**, median. Note battery/thermal state.

### 3.4 DORMANT measurement (`TOR_DORMANCY=true`)

Flip `TOR_DORMANCY = true`, **BUILD**, reinstall on the **same** phone.

1. **COLD:** same 5× protocol; expect **similar or slightly better** (warm data dir/guards reusable).
2. **RESUME-DORMANT:** background **>35s**, resume; expect the **large win** (SIGNAL ACTIVE wake vs. full
   restart). 5× median.
3. **Stress / correctness (flag ON):**
   - **20+ rapid background/resume cycles** — the feed keeps updating after each resume; no stuck
     "connected"-but-dead relay.
   - **Teardown integrity:** perform a **community switch** and a **duress reset** — real teardown must
     still fire (see greps).
   - **Kill-resilience:** from dormant, let the OS reclaim the service (`adb shell am kill com.stiq.client`
     or a long Doze), then resume — it must recover via the unchanged cold cascade.

### 3.5 logcat markers (exact strings — tag `StiqTor`)

```sh
# flag ON, background >30s → dormant, NOT killed:
adb logcat | grep -E "setDormant: SIGNAL DORMANT sent"      # MUST appear on background
adb logcat | grep -E "setActive: SIGNAL ACTIVE sent"        # MUST appear on resume
adb logcat | grep -E "stopTor\(\) called"                   # MUST NOT appear on background (flag ON)
                                                            #   MUST appear on community-switch + duress
# the abort we are guarding against — must be ABSENT across all 20+ cycles:
adb logcat | grep -i "hs_circuitmap"                        # ZERO hits = pass
```

> Contrast: with the flag **OFF**, backgrounding >30s DOES log `stopTor() called` (today's kill path) and
> resume runs the full cascade — that is the expected baseline, not a failure.

### 3.6 torrc parity check (optional but recommended)

Dump `app_TorService/torrc` for flag-OFF vs. flag-ON and diff:

- **flag-OFF** must match the pre-change torrc exactly (`ConnectionPadding 1` / `ReducedConnectionPadding 0`).
- **flag-ON** must add the dormancy block: `ConnectionPadding auto` / `ReducedConnectionPadding 1` /
  `DormantClientTimeout 600` (see `StiqTorModule.kt` buildTorrc). `KeepalivePeriod 60` stays in both.

### 3.7 Pass criteria

- Documented **median cold** and **median resume** for flag-OFF vs. flag-ON on the same low-end device
  (before/after table: cold median, resume median, delta, drop-rate over cycles).
- **Flag-ON resume-to-usable is materially lower** than flag-OFF resume — the core T4 win, quantified.
- **Zero `hs_circuitmap`** aborts and zero stuck-"connected"-but-dead sessions across ≥20 cycles (flag ON).
- `stopTor() called` **still fires** on community switch and duress reset (real teardown intact).

### 3.8 Rollback

Set `TOR_DORMANCY = false as boolean` in `client/src/config.ts` (committed default, dark) and rebuild. The
single flag drives both the torrc field and the AppState branch; flag-OFF emits the exact legacy torrc. Also
set `T4_METRIC = false as boolean` (committed default) so the `[T4-METRIC]` marker is dark in normal builds.

---

## 4. T12-S7 — Machine-readable reject vocabulary (calm copy + retry decision)

**Goal of the on-device check:** drive each rejection class from the composer/DM UI and confirm the feed
card / DM row shows the specific **calm sentence + exactly one next-step** (never a raw `[code]` or
`blocked:`), that **retryable** classes auto-resend and **terminal** classes do not, and that the code-
authoritative retry DECISION only activates once the relay advertises `reject_codes_version=3`.

### 4.1 Ordering — CLIENTS FIRST (mandatory)

The client's calm-message **rendering** is always on. The retry **decision** switches to the relay's code
table only when `caps.rejectCodesVersion >= CAPS_REJECT_CODES_MACHINE_MIN` (=3) **and**
`TRUST_RELAY_REJECT_CODES` (default `true`). Therefore:

1. **First: ship the v3-aware client against the still-v2 relay.** With the currently-deployed relay still
   advertising `reject_codes_version=2`, the client must fall back to the legacy prose heuristic and render
   byte-identically to today (no regression). This is the safety proof.
2. **Then: deploy the relay with `RejectCodesVersion=3`** and confirm the calm / code-authoritative path
   activates.

Never deploy the v3 relay before the v3-aware client is on the device.

### 4.2 Flag / relay matrix

| Phase | Client `TRUST_RELAY_REJECT_CODES` | Relay `reject_codes_version` | Expected |
|---|---|---|---|
| **Pre-flip** | `true` (committed default) | **2** (currently deployed) | legacy prose subtext, today's retry decision — **no regression** |
| **Post-flip** | `true` | **3** (new binary) | calm text + code-authoritative retry decision active |

> The relay in this tree already pins `const RejectCodesVersion = 3` (`relay/internal/policy/membership.go`).
> The "v2" side of the test is the **currently-deployed production relay**; the "flip" = deploying the newly
> built v3 relay binary. To reproduce a v2 relay in a lab if production is already upgraded, temporarily set
> that const to `2`, rebuild a scratch binary, and point the app at it — optional, only if you cannot reach a
> live v2 relay.

Only **one** client APK is needed (flag stays at its `true` default); the two phases differ by which relay it
talks to.

### 4.3 Relay gate + build (run first, before the client build)

```sh
cd relay
# if C: is low on space, redirect go's temp to D:  (PowerShell: $env:TMP="D:\tmp"; $env:TEMP="D:\tmp")
D:/tools/go/bin/go build ./...          # green
D:/tools/go/bin/go test ./...           # green (incl. capabilities_test, ratelimit_test, membership)
```

Cross-compile + deploy the v3 relay when you are ready for the post-flip phase (see §4.6 for the flip). The
one-command path is `deploy/stiq-up.sh` (relay + dashboard); or manually cross-compile
(`GOOS=linux GOARCH=amd64`), `scp` to `root@43.98.175.213` with the `id_stiq` key, and
`systemctl restart` the relay unit. Confirm the flip landed by checking NIP-11:
the relay's `stiq-capabilities.reject_codes_version` must read `3`.

### 4.4 Client build + install

**BUILD** (§1.2) off the committed tree (`TRUST_RELAY_REJECT_CODES` already `true`), install with
`adb install -r`.

### 4.5 On-device / on-relay smoke matrix

Point the app at the test relay **over Tor** and drive each class from the composer/DM UI. Expected rendered
strings (from `client/src/feed/rejectionMessages.ts`):

| Drive this | Reject code | Rendered text | Next-step | Retry? |
|---|---|---|---|---|
| Over-length post | `content_too_long` | **"This post is too long (max N characters)."** | "Shorten it and resend." | terminal (no auto-resend) |
| Post to broadcast channel as non-admin | `broadcast_only` | **"Only admins can post here."** | read-along | terminal |
| Hammer DMs past the per-minute cap | `rate_limited_dm` (+`retry_after`) | **"The community is busy right now."** | "Try again in 60s." | **retryable — auto-resends next window** |
| Exhaust posting tokens | `token_insufficient` / `token_required` | **"You're out of posting tokens."** | "Get more tokens, then resend." | terminal |
| Disallowed tag | `tag_scope` | calm tag-scope sentence | one next-step | terminal |

Then verify the flag/ordering behavior:

1. **Pre-flip (relay v2):** every class shows **today's prose subtext**, and the retry outcomes
   (markFailed/markRejected) are byte-identical to pre-change. No calm/code path yet.
2. **Post-flip (relay v3):** the **calm** messages activate; the DM-flood case **auto-resends on the next
   bounded window**; terminal classes do **not** resend.
3. **No raw leak:** confirm **no `[code]` bracket and no `blocked:` prefix** is ever visible in the UI in
   either phase.

### 4.6 The flip

Deploy the v3 relay binary (§4.3), confirm NIP-11 advertises `reject_codes_version: 3`, then re-drive the
matrix. No client rebuild is needed between phases — the client reads the version live from caps.

### 4.7 Pass criteria

- `go test ./...` (relay), `typecheck`, `jest`, `verify-deps` all green.
- On device: each rejection class renders its specific calm message + exactly one next-step; **retryable
  classes auto-resend, terminal classes do not**.
- **Pre-flip (relay v2) unchanged**; **post-flip (relay v3)** the calm / code-authoritative path is active.
- **No raw code/prose leaks** to the UI in either phase.

### 4.8 Rollback

- **Client:** `TRUST_RELAY_REJECT_CODES` is default-ON and is a kill-switch — set it `false as boolean` and
  rebuild to force the legacy prose heuristic even against a v3 relay (calm rendering still shows; only the
  DECISION reverts). The committed default stays `true`.
- **Relay:** to revert the vocabulary flip, redeploy the prior (v2) relay binary. Because ordering is
  clients-first, a client already in the field degrades safely to the legacy path when it sees v2 again.

---

## 5. T14-S6 — Snowflake + WebTunnel bootstrap + seeded-bridge path

**Goal of the on-device check:** confirm Snowflake and WebTunnel each reach **connected** when explicitly
pinned, that the **reach** preset starts the cascade at Snowflake, and that with a **seeded WebTunnel line**
in the join code and the flag ON, WebTunnel bootstraps **without the moat** (the closed gap).

### 5.1 Flag matrix

| APK | `COMMUNITY_SEEDED_BRIDGES` | purpose |
|---|---|---|
| **A (transport smoke)** | `false` (committed default) | Snowflake / WebTunnel / reach-preset connect |
| **B (seeded)** | `true` | seeded-bridge WebTunnel bootstrap without the moat |

Steps 3–4 (Snowflake/WebTunnel/reach) can be done on **APK A**; the seeded-bridge test (step 5) requires
**APK B** plus an organizer-side setup (below). No relay code flip — the seeded line rides the **join code**.

### 5.2 Organizer setup for the seeded-bridge test (precedes APK B)

On an organizer dashboard, POST a **private WebTunnel line** to the bridges store, then mint a fresh join
code that carries it:

```sh
# on the organizer host (loopback dashboard, per the deployment):
#   POST the webtunnel line to /api/bridges  (bridges.json), then generate a NEW join code
# decode the generated code and confirm json.br carries the line and the code stays < 4096 chars
```

Sanity before enrolling: decode the `stiq:join:2:…` code and verify `json.br` contains the seeded webtunnel
line and the total code length is `< 4096`.

### 5.3 Build + install

- **APK A:** **BUILD** off the committed tree (flag `false`), `adb install -r` (use `-d` if `-r` errors).
- **APK B:** flip `COMMUNITY_SEEDED_BRIDGES = true`, **BUILD**, reinstall.

### 5.4 On-device steps

On **APK A**:

1. **Settings → Connection → Advanced**, pin transport = **Snowflake**, apply. Confirm the ConnectionSheet
   dot reaches **connected** and the bootstrap % advances. Snowflake is slow — **allow up to the 180–240s
   Snowflake timeout**.
2. Repeat with transport = **WebTunnel** (needs either the moat reachable or a seeded `br` in the active join
   code) → **connected**.
3. Select the **"Max reachability" (reach)** preset → confirm the cascade **starts at Snowflake**
   (`connectByMode()`) and connects.

On **APK B** (seeded, flag ON):

4. Enroll a **clean install** against the seeded join code from §5.2. On a network where the **moat is
   blocked**, confirm **WebTunnel still bootstraps** from the seeded line (gap closed). If you have no
   censored network, verify via logcat that `resolveBridges('webtunnel')` returned the **seeded line first**.

### 5.5 logcat markers

```sh
adb logcat -c
# bootstrap progress + transport selection:
adb logcat | grep -iE "bootstrap|snowflake|webtunnel"     # % advances to 100 / "connected"
# seeded-bridge proof (flag ON, moat blocked):
adb logcat | grep -iE "resolveBridges|seeded"             # seeded webtunnel line resolved FIRST
```

### 5.6 Pass criteria

- **Snowflake** and **WebTunnel** each reach **connected** on device when explicitly selected (within their
  timeouts).
- **reach** preset connects starting at **Snowflake**.
- With a seeded WebTunnel line in the join code and the flag ON, **WebTunnel bootstraps without the moat**
  (confirmed on-device on a censored network, or via logcat that the seeded line resolved first).
- `verify-deps` + `typecheck` + `jest` all green before the build.
- (If a release variant is ever requested, note it is still **not** smoke-tested — keep `assembleDebug`.)

### 5.7 Rollback

Set `COMMUNITY_SEEDED_BRIDGES = false as boolean` in `client/src/config.ts` (committed default) and rebuild.
With the flag off, `seededBridgesFor` returns `[]` and `resolveBridges` output is byte-identical to today
(built-in bridge set only; `DEFAULT_WEBTUNNEL_BRIDGES` empty).

---

## 6. Sign-off checklist

| Item | Build(s) | Relay/org prereq | On-device pass gate | Committed-dark flag |
|---|---|---|---|---|
| **T2-S7** | A `GUIDED_AUTO_LADDER=false`, B `=true` | none | OFF = master-identical; ON = ladder escalates + per-class memory + reach→Snowflake; no location prompt; one Tor bind/rung | `GUIDED_AUTO_LADDER=false` |
| **T4-S4** | BASELINE `TOR_DORMANCY=false`, DORMANT `=true` | none | resume-to-usable materially lower ON; zero `hs_circuitmap`; `stopTor() called` still on switch/duress | `TOR_DORMANCY=false` |
| **T12-S7** | one APK `TRUST_RELAY_REJECT_CODES=true` | **clients-first:** ship client (relay still v2) → then deploy relay `RejectCodesVersion=3` | pre-flip prose unchanged; post-flip calm text + correct retry/terminal; no `[code]`/`blocked:` leak | `TRUST_RELAY_REJECT_CODES=true` (default-ON kill-switch) |
| **T14-S6** | A `COMMUNITY_SEEDED_BRIDGES=false`, B `=true` | organizer POSTs seeded webtunnel line + new join code | Snowflake+WebTunnel connect; reach→Snowflake; seeded WebTunnel bootstraps sans moat | `COMMUNITY_SEEDED_BRIDGES=false` |

**Before committing anything:** confirm `client/src/config.ts` has all five flags at their committed defaults
above (T12's `TRUST_RELAY_REJECT_CODES` is default `true`; `GUIDED_AUTO_LADDER`, `TOR_DORMANCY`, `T4_METRIC`,
`COMMUNITY_SEEDED_BRIDGES` default `false`). The `[T4-METRIC]` marker is gated on the **`T4_METRIC`** config
flag (committed default OFF) — NOT `__DEV__` (the `bundleInDebug=true` debug APK bundles with `--dev false`, so
`__DEV__` is false on-device and a `__DEV__` gate would be dead-code-eliminated). Record the T4 before/after
timing table and the T12/T14 pass observations, and hand them to the reviewer.
