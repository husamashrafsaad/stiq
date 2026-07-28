# Bridge diagnosis on the Arti backend — 2026-07-27

Device: Samsung SM-S918B (S23 Ultra), `R5CW41A60JP`, Android 16, release APK (arm64), vc8.
Private doc — top-level `*.md` are denied from the public export.

## Headline

**The Arti↔pluggable-transport integration is CORRECT and proven on device. Bridges still do not
carry traffic here because no bridge endpoint is reachable from this network.** Those are two
different problems and they were conflated in every earlier note, including this session's own
first read of the evidence.

A separate, real, and much more damaging bug was found and fixed along the way: Arti reported
`connected 100%` while its circuit manager had **no usable guards at all**, so the connect ladder
treated a completely dead rung as a success and never escalated.

## What was measured

### 1. PT integration — WORKS (proven)

Arti instruments itself with `tracing`, not `log`, and `android_logger` only ever sees `log`
records. So the entire 417-crate diagnostic surface was invisible: a full logcat capture during a
failing bridge connect produced 120 lines, **all** of them our own `log::info!` calls. Adding
`tracing = { features = ["log"] }` to `client/arti-ffi/Cargo.toml` routes arti's own events into
logcat through the logger already installed. First capture after that change:

```
tor_ptmgr: Got a request for transport snowflake, which is not currently running. Launching it.
tor_ptmgr::ipc::sealed: Launching pluggable transport at …/lib/arm64/libSnowflake.so
tor_ptmgr::ipc::sealed: Transport 'snowflake' uses method PtClientMethod { kind: V5, endpoint: 127.0.0.1:35085 }
tor_ptmgr::ipc: PT binary initialisation done
tor_ptmgr: Successfully launched PT for snowflake at PtClientMethod { kind: V5, endpoint: 127.0.0.1:35085 }.
tor_chanmgr::factory: Attempting to open a new channel to [192.0.2.4:80 via snowflake $8838…]
```

That is the complete managed-PT handshake succeeding: spawn from `nativeLibraryDir`, SOCKS5
endpoint negotiated, and arti then dialling bridges *through* it. `libLyrebird.so` and
`libSnowflake.so` were both confirmed as real child processes (`ps -A`, PPID = the app).

**The 2026-07-11 NO-GO's top blocker — Android W^X / exec-from-app-storage — is empirically dead.**

### 2. Why nothing connects — bridge endpoints are unreachable

`tor_circmgr::mgr: Couldn't pick action for circuit attempt 1: error: Unable to select a guard
relay: No usable guards. Rejected 27/29 as down, then 0/2 as pending, then 2/2 as unsuitable to
purpose, then 0/0 with filter.`

Probed straight from the device shell (`curl`, no Tor, no Arti involved), so this is a property of
the network and not of our code:

| Bridge set | Result |
|---|---|
| All **8** bundled obfs4 bridges (`bridges.ts`) | 8/8 unreachable — 2 refused instantly (retired hosts), 6 timed out |
| **16** fresh obfs4 bridges sampled evenly across the 7700-line scriptzteam collector | 16/16 unreachable |

**24/24**, across unrelated IPs, ASNs and ports. Meanwhile on the same device, same moment:
clearnet `http://example.com` returned **200**, and direct Tor connected in **1.4 s** and reached
the relay onion fine. The failure mode is `EHOSTUNREACH` in ~4 ms — an ICMP rejection, not a
timeout — which is what active filtering looks like, not coincidental bridge downtime.

Snowflake also fails, but that is weaker evidence: its broker/STUN/WebRTC path can be blocked
independently.

**Conclusion: this network permits direct Tor but blocks published bridge endpoints.** Since
published bridge lists are trivially enumerable by a censor and the guard list is not, that
asymmetry is coherent.

### 3. Arti lies about being connected — FIXED at the diagnosis level, not yet at the fix level

```
08:43:42.719  tor_circmgr::mgr: … No usable guards. Rejected 27/29 as down …
08:43:42.731  arti_mobile: connected 100% Connected socks=40469
```

**12 milliseconds apart.** Arti's bootstrap status reaching 100% means *the directory is usable* —
which a cached consensus satisfies without a single working channel. Our integration treats that as
"connected", and `connectTransport()` in `App.tsx` returns rung-success on it.

Consequence: the ladder parks on a dead bridge rung and **never reaches its own moat-fetched-bridges
fallback**. The app's best chance of working under censorship is unreachable because a dead rung
claims victory.

Not yet fixed — see "Still open" below. The right semantic for STIQ is that a transport counts as
working only when it can actually reach the relay.

### 4. The state-lock leak — FIXED

Second `startTor` in a process lifetime failed forever with `operation not implemented: Error
setting up the guard manager` (GuardMgr reports a missed lock as `NoLock` → `NotImplemented`).

Root cause: **dropping a `TorClient` does not abort the tokio tasks arti spawned from it.** dirmgr
and chanmgr keep retrying on their own tasks and each holds an `Arc` of the state manager, so
`state/state.lock` stays held while they run. Against unreachable bridges those retry loops are
effectively unbounded.

`TorClient::wait_for_stop()` is **not** a reliable release signal, despite arti's own doc comment
suggesting it: measured resolving in **845 ms** on a stop whose lock was still held **30 s** later.

Retrying harder does not work, and this was measured rather than assumed:

| Retry budget | Outcome |
|---|---|
| 32 attempts (8 s) | failed |
| 120 attempts (30 s) | failed identically |

**Fix:** the tokio runtime is now owned per daemon lifecycle (`rt_slot()` in `lib.rs`) instead of
being a process-wide `OnceLock`, and `arti_stop` calls `Runtime::shutdown_timeout`, which *aborts*
every outstanding task rather than awaiting it. That drops the last `Arc` and releases the lock
deterministically. The failed-start path does the same — a rung that failed still spawned tasks, and
leaving them running is exactly what kills the next rung.

## Fixed this session

- Per-lifecycle tokio runtime + `shutdown_timeout` (above). `client/arti-ffi/src/lib.rs`.
- `tracing` → `log` bridge, so arti's diagnostics are visible on device at all.
- Onion-service PoW (`hs-pow-full`): our relay runs `HiddenServicePoWDefensesEnabled 1`, and prop327
  *deprioritises rather than rejects*, so the gap was invisible in testing and would only have bitten
  under exactly the load the defense exists for.
- 16 KB ELF page alignment on every shipped `.so` (verified `align=0x4000`), incl. the Go PT binaries.
- `foregroundLock` default wait retuned 10 s → 2 s for Arti's near-instant stop; regression-lock test
  moved with it deliberately.

## Still open

1. **The false `connected` signal (§3).** The highest-value remaining fix. A rung must be accepted
   only when it can carry traffic. The relay onion is already available natively (it arrives as the
   `onionAuth` host), so this can be done in the daemon without a TS ladder refactor — but note the
   two bugs compound: rung-failover is only useful now that §4 lets the next rung start at all.
2. **A reachable bridge.** Nothing in the client can fix an unreachable bridge pool. The real product
   answer for a censored community is a *private* bridge the censor has not enumerated.
   ⚠ **Do not simply co-locate one with the relay:** a bridge publicly advertises its IP, the relay
   onion exists to hide its IP, and putting both on one host hands every user an IP that also hosts
   the hidden service. That is an anonymity regression and needs an explicit decision, ideally a
   separate host.
3. **Live `reconfigure()` instead of teardown-per-rung.** Verified supported in arti-client 0.28:
   `reconfigure_inner` reconfigures circmgr (guards/bridges), calls
   `pt_mgr.reconfigure(how, new_config.bridges.transports)`, and retires HS circuits. The only
   `cannot_change` in circmgr/guardmgr/ptmgr is `preemptive_circuits.initial_predicted_ports`, which
   we never vary. This would make preset switching instant and is what the audit means by a
   long-lived reactor.
4. **The bundled obfs4 list is stale** regardless of the blocking — two of the eight hosts actively
   refuse connections.

## Traps worth remembering

- Arti uses `tracing`; `android_logger` sees only `log`. Without the bridge feature you are debugging
  blind and will misread cache-warm bootstraps as working connections.
- A 2.2 s "bridge connect" with 9906 microdescriptors is a **cached** directory, not a working path.
- Arti DEBUG dumps full bridge lines and guard identities into logcat. Ship at INFO — the valuable
  `tor_ptmgr` lines are INFO anyway.
- `adb shell` inside a `while read` loop eats stdin and silently truncates the loop; use `</dev/null`.
- Google Play Protect blocks `adb install` behind a "send app to Google" dialog. Answer **Don't
  send** — uploading this APK to Google contradicts the operator-anonymity model.
