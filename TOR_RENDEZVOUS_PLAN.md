# Tor onion-rendezvous stability — findings + work plan

**Status 2026-07-15.** Branch `worktree-tor-stability-speed`, last commit `dad8a7f`.
Written to survive compaction: everything needed to resume is in this file. Companion docs:
`TOR_HARDENING_HANDOFF.md` (the W1–W4 hardening pass), `deploy/RUNBOOK_SINGLE_ONION.md`.

---

## 0. READ THIS FIRST — the headline, and one wrong turn to avoid

**Onboarding works.** Verified end-to-end on a Galaxy S23 Ultra (SM-S918B, Android 16 / SDK 36)
on 2026-07-15: join code parsed, Tor connected, enrollment signed server-side
(`[mailbox] signed enrollment for invite STIQ-3MA2-9WFQ-EB5A` + fresh `membership.json` entry),
feed synced, reads and writes both work. Device PIN is **1234**.

**DO NOT "fix the 60s direct→obfs4 watchdog." It is not the bug.** An earlier diagnosis in this
workstream (including one I wrote and put in memory) blamed `DIRECT_BOOTSTRAP_TIMEOUT_MS`
(App.tsx:563) after seeing `startTor(direct)` → ~61s → `startTor(obfs4)` in logcat. **That was
wrong.** That gap is the *relay-failure escalation*, not a bootstrap deadline.

**Direct Tor bootstraps in 4.26 seconds on this device and network.** The real bug is that four
onion-rendezvous failures in 16.4 seconds tear down a perfectly healthy transport.

---

## 1. The bug, with the evidence

Cold start, 16:00 run, installed APK md5 `ed2df11e8560f3146326761d30d6b94f`. Logcat, `StiqSocket`
and `StiqTor` interleaved (this is the single most useful command in this whole doc):

```
adb logcat -d | grep -E "StiqSocket: stiq-socket-[0-9]+ connect (start|failed)|StiqTor : (startTor|stopTor|newCircuit|setActive)"
```

```
16:00:24.398  startTor() called transport=direct
16:00:28.655  stiq-socket-1 connect start     <-- Tor CONNECTED in 4.26s
16:00:30.779  stiq-socket-1 connect failed    "SOCKS connect failed rep=1"   streak=1 -> NEWNYM 30.797
16:00:33.107  stiq-socket-2 connect start
16:00:34.483  stiq-socket-2 connect failed                                   streak=2
16:00:36.271  stiq-socket-3 connect start
16:00:37.208  stiq-socket-3 connect failed                                   streak=3 -> NEWNYM 37.212
16:00:44.259  stiq-socket-4 connect start
16:00:45.096  stiq-socket-4 connect failed                                   streak=4 -> ESCALATE
16:00:45.100  stopTor() called
16:00:46.012  startTor() called transport=obfs4     <-- never opened a socket
16:02:16.123  startTor() called transport=snowflake
16:04:31.931  stiq-socket-5 connect start
16:04:40.812  stiq-socket-5 websocket open          <-- FIRST try, events stream fine
```

**Time to usable: 4m16s, when direct Tor was up in 4.26s.**

### Why `socket-1 connect start` proves Tor was connected
`startRelay()` (App.tsx:2040) early-returns unless `manager.isLive()`. `isLive()` is
`state === 'connected' && socks !== null`. And `connected` is emitted **only at `PROGRESS=100`** —
StiqTorModule.kt:257 deliberately maps `STATUS_ON` to `bootstrapping(95)` instead, with a comment
explaining that emitting `connected` there "causes the relay WebSocket to attempt the onion before
Tor has built circuits." So a socket connect start at 16:00:28.655 means real bootstrap 100% by
then. **That closes the "maybe direct never bootstrapped" hypothesis.**

### The onion, the auth key, and the relay are all FINE
- Snowflake's *first* dial succeeded → the onion is reachable and `community.auth` is correct.
- Server checked live: `tor@default`, `tor`, `stiq-relay`, `stiq-organizer` all **active**;
  `/var/lib/tor/stiq-relay/hostname` == the join code's onion
  (`3uuljqeievngydytuwjxviz4wjf3pjajqpxjv722pnjtbym5jq7iayyd.onion`);
  `authorized_clients/community.auth` present; `HiddenServicePort 80 127.0.0.1:3334` and
  `stiq-relay` listening on `127.0.0.1:3334`.
- Orbot on the same phone/WiFi reports "Connected to the Tor Network" → direct Tor is not blocked.

**Nothing is broken in the transport or the server. The app is blaming the transport for an onion
that just needed a moment.**

### The mechanism — App.tsx `onRelayDown`, inside `startRelay()`
| What | Where | Value |
|---|---|---|
| streak increment | App.tsx:2084 | `relayFailureStreak = receivedData ? 0 : relayFailureStreak + 1` |
| NEWNYM every 2nd failure | App.tsx:2089 | `shouldRotateCircuit(streak)` → `streak % 2 === 1` (fires on 1,3,5…) |
| escalate | App.tsx:2099 | `relayFailureStreak >= 4 && … && manager.getState() === 'connected'` |
| → sets | App.tsx:2104 | `bridgeStartTier = nextTier`, clears cached bridges, `disconnect()` + `runCascade()` |
| backoff | `src/nostr/reconnectBackoff.ts:10,34` | `RELAY_BACKOFF_BASE_MS=5_000` (5/10/20/40/60s ±20%), `RELAY_NEWNYM_EVERY=2` |
| ladder position, sticky | App.tsx:637 | `let bridgeStartTier = -1` — never de-escalates within a session |

Four things compound:

1. **The fuse is count-based, not time-based.** Each failure returns in ~1–2s, so "4 failures" is
   16 seconds of wall clock — not the minutes the comment's intent implies.
2. **NEWNYM makes the next dial worse.** It drops the client's HS-descriptor cache and half-built
   circuits, so each rotation forces a fresh descriptor fetch. This codebase's *own* torrc comment
   (StiqTorModule.kt:1526) says: *"we deliberately do NOT spam SIGNAL NEWNYM — that doesn't refresh
   a live circuit and only costs reachability."* The keep-alive path learned this; the reconnect
   path did not.
3. **It escalates away from the transport that just proved itself** (4.26s bootstrap) toward obfs4
   and snowflake, which are worse for onion rendezvous on this phone (see
   [[stiq-posting-fails-onion-over-bridges]] — obfs4 bridge-only can't complete rendezvous here).
4. **It's a one-way ratchet within a session.** `bridgeStartTier` is sticky, and `connectBest()`
   discards a cached `direct` once `bridgeStartTier >= 0`. 16 seconds of bad luck pins you to
   snowflake until relaunch. (It *does* recover next launch via the 20s direct re-probe,
   App.tsx:571 — so this is severe-per-session, not permanent.)

**Transport health and onion reachability are different signals and must not share a 16s fuse.**
The escalation *mechanism* is defensible (a network can allow Tor but throttle rendezvous — that is
the documented intent at App.tsx:2092-2096). It is **mistuned by an order of magnitude**, and it
fires before the descriptor has had a fair chance.

---

## 2. Already done and VERIFIED ON DEVICE — commit `dad8a7f`

APK: `D:\stiq\stiq-tor-devfixes-dad8a7f-arm64.apk` (86MB, md5 `ed2df11e8560f3146326761d30d6b94f`).
Installed md5 matched. `tsc` 0 · jest 244 suites / 2527 passing · Kotlin compiles.

| Fix | Before | After (device-proven) |
|---|---|---|
| Redundant teardown | `stopTor()` ×3 per escalation | **×1**; stop→next start now **10ms** |
| Metro retry spam | every 2s forever | **0** lines matching `8081\|packager\|HMRClient` |
| Reliability nudge | never fired after enrolling | **fired at +6s**, user granted it |

- **stopTor ×3 was latency, not log noise.** Each stop serializes on the native lifecycle executor
  and can block ~10s. Path: connect()'s timeout stops → `connectBest()` disconnect()s → `coldConnect()`
  hits the webtunnel tier, `resolveBridges` returns `[]` (`DEFAULT_WEBTUNNEL_BRIDGES` is empty),
  returns false *without starting anything*, disconnect()s again. Fixed via `backendMaybeRunning` in
  `TorManager`. **Initialised `true` on purpose** — a dormant/orphaned daemon this manager never
  started is still alive, so the FIRST stop must always hammer. `stopBackendIfRunning()` **must not
  be `async`**: the extra microtask hop broke the existing supersede test (caller emitted before the
  new attempt re-subscribed). Two regression tests lock both halves.
- **Metro spam** = `getUseDeveloperSupport() = BuildConfig.DEBUG` while `bundleInDebug=true` (a field
  build with no dev server). Now `BuildConfig.DEV_SUPPORT`, default `!bundleInDebug`.
  **TRADEOFF: no red box in field builds** → `-PdevSupport=true` restores it.
- Nudge moved from the one-shot `runtime.init().finally()` read (X3) to the enrolled false→true
  transition effect (App.tsx:462).

Verify commands:
```
adb logcat -d | grep -c "StiqTor : stopTor() called"          # expect 1 per escalation
adb logcat -d | grep -icE "8081|packager|HMRClient"           # expect 0
adb shell dumpsys deviceidle whitelist | grep -i stiq         # expect user,com.stiq.client
```

---

## 3. A REGRESSION I INTRODUCED — fix this with W2 below

The nudge dialog fires at **+6s, mid-rendezvous**, and it perturbs the connection:

```
16:00:29.203  battery dialog created            <-- the nudge
16:00:33.107  stiq-socket-2 connect start       <-- immediate retry, ~2.3s after the last failure
16:00:33.109  setActive: SIGNAL ACTIVE sent     <-- spurious; the daemon was never dormant
16:00:34.483  stiq-socket-2 connect failed      <-- burned failure #2 of the 4 that escalate
```

The dialog steals focus → `AppState` goes background→active → `'active'` **unconditionally** calls
`torDormancyRef.current?.exit()` (App.tsx:1310, because `TOR_DORMANCY` is true) → `exit()` fires
`torActive()` (App.tsx:2468) and `resumeFromDormant()` → `doResume()` → `startRelay()` **immediately,
with no backoff**. 2.3s is well under `relayBackoffMs(1)`'s 4–6s floor.

**This exposes a bigger, pre-existing bug than the nudge itself: the resume path bypasses reconnect
backoff entirely.** Every notification-shade pull, dialog, or app switch triggers an immediate onion
dial with no backoff and no streak awareness. Rapid app-switching hammers the onion and accelerates
escalation.

---

## 4. Doc/reality corrections — believe THIS file, not the older handoffs

| Claim in `TOR_HARDENING_HANDOFF.md` / memory | Reality |
|---|---|
| "Ships dark: `TOR_DORMANCY=false`" | **`TOR_DORMANCY = true`** — `client/src/config.ts:87` |
| "Ships dark: `TOR_REATTACH=false`" | **`TOR_REATTACH = true`** — `StiqTorModule.kt:46` |
| `GUIDED_AUTO_LADDER` | genuinely `false` — `config.ts:77`. `src/tor/ladder.ts` is **dead code today**; the live cascade is `connectBest()`/`coldConnect()` in App.tsx |

Both complex lifecycles are **live** on the build being field-tested. That is exactly why the nudge
could perturb Tor. Anyone reading the old handoff will reason about the wrong code path.

Also: **`__DEV__` is already FALSE in this debug APK** (the RN plugin bundles `--dev false` when
`debuggableVariants=[]`; documented at `config.ts:92`). So `console.log`→logcat was *already* dead
before my change — the dev-support change cost no JS logging. Only ~1 `ReactNativeJS` line exists
either way. Native tags (`StiqTor`, `StiqSocket`) are the real instrumentation.

---

## 5. The work plan, in order

Ordering rationale: **W1 first — tuning W3/W4 without knowing whether a failure is a descriptor miss
or an auth failure is guesswork.**

### W1 — `ExtendedErrors` on the SOCKS port (do this FIRST; nearly free)
Today every failure is `SOCKS connect failed rep=1` (StiqSocketModule.kt:240) — descriptor-not-found,
intro-failed, rendezvous-failed and *wrong client auth* are all the same opaque byte.

- Change `appendLine("SOCKSPort auto IsolateSOCKSAuth")` → add `ExtendedErrors`
  (**StiqTorModule.kt:1486**). Supported since tor 0.4.3; bundled tor is **0.4.8.22**.
- Tor then returns: `0xF0` descriptor-can't-be-found, `0xF1` descriptor-invalid, `0xF2` intro-failed,
  `0xF3` rendezvous-failed, `0xF4` **missing client auth**, `0xF5` **wrong client auth**,
  `0xF6` invalid-address, `0xF7` intro-timed-out.
- `socks5Connect` (StiqSocketModule.kt:184) already parses `reply[1]` — decode + log it.
- **Surface-safe:** a torrc line + a native log string. No new `@ReactMethod`/event → does not
  violate the frozen-JS-Tor-surface rule (§6).
- Arti note: `ExtendedErrors` is a C-tor SocksPort flag; harmless/ignored elsewhere.

**Acceptance:** reproduce §1 and read the actual code behind the four failures. Everything below is
tuned against that answer.

### W2 — Don't let the resume path hammer the onion (fixes §3, incl. my regression)
- Gate the reliability nudge (App.tsx:462) on Tor connected **and** the relay synced — not the bare
  enrolled transition. It must not fire at +6s into a rendezvous.
- Make `doResume()`/`startRelay()` respect `relayBackoffMs` / a minimum inter-attempt interval, so a
  focus-steal can't inject an un-backed-off dial.
- Don't send `SIGNAL ACTIVE` when the daemon was never dormant (`exit()` at App.tsx:2465-2473 runs
  unconditionally on `'active'`; `dormant` was false).

### W3 — Stop NEWNYM-ing mid-rendezvous
- `RELAY_NEWNYM_EVERY = 2` (reconnectBackoff.ts:34) rotates on failures 1,3,5 — i.e. the *first*
  failure already nukes the descriptor cache.
- Don't rotate for the first N failures; rotate only on a long streak; never within ~10s of a prior
  NEWNYM (tor rate-limits it anyway, so early rotations are both harmful and ignored).
- Honour StiqTorModule.kt:1526's own stated policy.

### W4 — Re-tune escalation: time, not count; and let it de-escalate
- App.tsx:2099 `relayFailureStreak >= 4` → require a high streak **AND** a real elapsed window
  (60–90s) since the transport reached `connected`.
- Never escalate away from a transport that bootstrapped fast (e.g. < 10s) on a rendezvous-only
  signal.
- Make `bridgeStartTier` (App.tsx:637) **de-escalate**: periodically re-probe direct instead of
  ratcheting one-way for the session.

### W5 — Race the rendezvous instead of retrying serially (the big win)
Onion rendezvous is a lottery — buy 3 tickets at once instead of one every 5 seconds.
- The machinery already exists: `SOCKSPort auto IsolateSOCKSAuth` is **pinned explicitly**
  (StiqTorModule.kt:1486, and see its comment at :1479-1485) and `StiqSocketModule` gives every
  connect a unique SOCKS username/password (its header comment, audit #49) — **so each dial already
  gets its own independent circuit.**
- Fire 2–3 concurrent dials, take the winner, drop the losers. No new native surface needed.

### W6 — Pre-warm the descriptor before the first dial
`BOOTSTRAP=100` means "I have a circuit", not "I have the hidden-service descriptor". The first dial
goes out 4.26s after bootstrap and guesses.
- Control port supports `HSFETCH <addr>` + `SETEVENTS HS_DESC` → `HS_DESC REQUESTED/RECEIVED/FAILED`.
  Fetch the descriptor, dial when it's actually ready.
- Most powerful item here, and the most work. **Watch the surface rule (§6)**: keep it inside the
  native module / reuse `sendControlSignal`-style plumbing rather than adding a JS-visible API.

### W7 — Server-side single-onion flip (**BLOCKED on the user**)
Directly relevant: single onion puts the *service* side at one hop to the rendezvous point, cutting
the failure surface on exactly the path that's failing here. Baseline already measured pre-flip:
auth-holding client **200 @ 6.35s cold / ~2.6s warm**; keyless blocked.
- Run `sudo bash deploy/flip-single-onion.sh` (NOT `stiq-up.sh` — that box is not installer-maintained).
- **Standing rule: the flip is user-run over SSH only, never by the agent.** Do not route around it.

---

## 6. Guardrails — do not violate these

- **The JS Tor surface is FROZEN for Arti-swappability.** No new `@ReactMethod`/events on
  `StiqTorModule`. New native power APIs go in `StiqPowerModule`. W1/W6 must respect this.
- **Every fix stays flag/config-revertable** (`TOR_DORMANCY` / `TOR_REATTACH` / `--no-single-onion`).
- **The single-onion flip is user-run only** (§W7). Client-auth wins over single-onion; if the compat
  gate ever fails, single-onion is what gets rolled back, never client-auth.
- **Push is BLOCKED**: local `master` also carries the unrelated comment-notifications workstream's
  3 unpushed commits (`a7528c5`, `d75bd7d`, `487d6a0`). The user must explicitly name that content.
- `tor --verify-config` **as root always fails** (it validates HiddenServiceDir ownership against the
  invoking user). Use `runuser -u debian-tor -- tor --verify-config`.
- Server: `root@43.98.175.213` with the `id_stiq` key. **Never `pkill -f`/`pgrep -f <pattern>` over
  SSH** — the remote shell's cmdline self-matches and kills your own session (exit 255).
- **Jest flake**: `__tests__/App.test.tsx`, `src/app/AppRuntime.test.ts`,
  `src/app/screens/MainScreen.backhandler.test.tsx` time out at the 5s default under full-suite load
  but pass in isolation. **Verify any "failure" in isolation before believing it.**

---

## 7. Reproducing on device

```sh
adb install -r D:/stiq/stiq-tor-devfixes-dad8a7f-arm64.apk
adb shell am force-stop com.stiq.client; adb logcat -c
adb shell am start -n com.stiq.client/.MainActivity
sleep 45
adb logcat -d | grep -E "StiqSocket: stiq-socket-[0-9]+ connect (start|failed)|StiqTor : (startTor|stopTor|newCircuit|setActive)"
```
Device: SM-S918B, Android 16 / SDK 36, transport_id 2. **PIN 1234.** App targets SDK 34 → exempt from
the API-35 `dataSync` FGS 6h budget + `onTimeout` (TOR-NATIVE-1's P0 refutation **confirmed on real
Android 16 hardware**).

Build (from the worktree):
```sh
cd client && npm run verify-deps              # MUST pass — the @noble/hashes trap
cd android && export JAVA_HOME="C:/Program Files/Android/Android Studio/jbr"
./gradlew assembleDebug -PreactNativeArchitectures=arm64-v8a
# BuildConfig sanity: DEV_SUPPORT=false while DEBUG=true
grep -E "DEV_SUPPORT|DEBUG" app/build/generated/source/buildConfig/debug/com/stiq/client/BuildConfig.java
```

## 8. Anchor table (verified against the tree at `dad8a7f`)

| Anchor | File:line |
|---|---|
| streak increment / NEWNYM / escalate | `client/App.tsx:2084` / `:2089` / `:2099` |
| `startRelay()` (gated on `isLive()`) | `client/App.tsx:2040` |
| `bridgeStartTier` (sticky) | `client/App.tsx:637` |
| direct deadlines (60s cold / 20s re-probe) | `client/App.tsx:563` / `:571` |
| `AppState 'active'` → `exit()` | `client/App.tsx:1310` |
| `exit()` → `torActive()` | `client/App.tsx:2468` |
| reliability nudge effect (mine) | `client/App.tsx:462` |
| backoff + NEWNYM cadence | `client/src/nostr/reconnectBackoff.ts:10` / `:34` |
| `TOR_DORMANCY = true` | `client/src/config.ts:87` |
| `TOR_REATTACH = true` | `client/android/.../StiqTorModule.kt:46` |
| `SOCKSPort auto IsolateSOCKSAuth` (W1 edit here) | `client/android/.../StiqTorModule.kt:1486` |
| "do NOT spam SIGNAL NEWNYM" policy comment | `client/android/.../StiqTorModule.kt:1526` |
| `STATUS_ON` → bootstrapping(95), not connected | `client/android/.../StiqTorModule.kt:257` |
| `newCircuit()` (NEWNYM) | `client/android/.../StiqTorModule.kt:1005` |
| `socks5Connect` / `rep=` throw (W1 decode here) | `client/android/.../StiqSocketModule.kt:184` / `:240` |
