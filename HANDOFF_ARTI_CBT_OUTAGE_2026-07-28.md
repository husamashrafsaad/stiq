# HANDOFF — Arti CBT field outage: root cause, fix, perf results, compatibility audit (2026-07-28)

Branch: `claude/beat-bitchat-perf` (worktree `D:\w\bbperf`). Session 3 of the Arti perf workstream —
continues HANDOFF_ARTI_SESSION3_2026-07-28.md. **Not merged to master; merging stays user-gated.**

## 0. Executive summary

Three user field reports on vc12 — "channels/groups/spaces load nothing", "posting in channels
sometimes says out of tokens", "not faster than C-tor" — all reduced to TWO causes:

1. **The phone was on vc10 (master, C-tor)** for part of the perception window; reinstalling vc12
   fixed nothing though, because —
2. **arti's learned circuit-build-timeout (CBT) estimator strangles onion-service circuits.**
   Confirmed on-device with a scoped-debug build: every HS failure was
   `error=Circuit took too long to build`. Fixed with a one-line consensus-param override
   (`cbtmintimeout` = 10 000 ms). Verified healed on-device.

The perf overhaul (early Tor start, non-blocking reachability probe, live credential install,
staggered bridge-fetch race) is implemented, device-proven, and measured: **JS start → Tor start
0.93 s (was 5.4 s); connected 5.2 s (was 17.5 s warm / 36.7 s cold)**, probe verdict arrives in
the background.

## 1. The outage — root cause chain (Phase-1 evidence, in order)

* Wedged live process (38 min uptime): app held its SOCKS listener + **2 ESTAB direct guards
  (:9001) and ZERO loopback streams** — relay WS dead, UI was pure cache. Spaces/scoped subs and
  token draws all ride that transport → both field bugs at once.
* `logcat`: `tor_circmgr::hspool: Too many preemptive onion service circuits failed; waiting a
  while.` recurring all session; app connects to the relay onion failing
  `rep=0x06 TorNetworkTimeout` in ~6.5 s (arti-internal; NOT our 120 s socks.rs ceiling).
* Server ruled out via SSH: tor/relay/organizer all active, load 0.08, and the relay accepted the
  user's own kind-7/1111 events at 05:13–05:21 — the client died alone.
* Fresh-launch repro: same failure signature 5 s after `connected`, so not the
  dormancy/NAT-zombie theory.
* Diagnostic .so (`tor_circmgr/tor_hsclient/tor_guardmgr=debug`, LOCAL ONLY, reverted):
  `hspool: Unable to build preemptive circuit for onion services error=Circuit took too long to
  build`, `failed hsdir desc fetch … error=circuit failed`, `Failed to obtain any circuit to use
  as a rendezvous circuit`.

**Mechanism:** arti's Pareto CBT estimator (tor-circmgr `timeouts/pareto.rs`) activates after 100
observed builds (`cbtmincircs`) and then times out builds at the learned 80th percentile
(`cbtquantile`), clamped only by `cbt_min_timeout` — **whose arti default is 10 MILLISECONDS**
(tor-netdir `params.rs`; C-tor's effective client floor is 1500 ms + a reset heuristic). STIQ's
workload is pathological for it: socks.rs deliberately isolates EVERY stream onto its own circuit,
so a session observes hundreds of fast 3-hop builds on a good network and learns a sub-second
timeout; HS work (HsDir fetch → intro → rendezvous, the only thing this app does) then fails
wholesale while bootstrap still reports 100%. Explains "smoked fine on day 1 (vc12), broke on
day 2": day 1 was inside the first 100 builds. State persists in `app_ArtiState`, so restarts
didn't help.

## 2. The fix

`client/arti-ffi/src/lib.rs` (config-builder block):

```rust
builder.override_net_params().insert("cbtmintimeout".to_owned(), 10_000);
```

* Clamp applied at READ time (`pareto.rs timeouts(): max(computed, min_timeout)`) → **heals an
  already-poisoned persisted state without a wipe**.
* Learning stays ON (can still adapt UP past 10 s on genuinely slow networks); only learning DOWN
  into real-world mobile HS build times is forbidden.
* `override_net_params` beats consensus by design — no consensus value can re-open this.

**On-device verification (same poisoned state):** one transient abandon in the first seconds
(estimator params apply on first netdir), then zero `Too many preemptive` warnings, HS circuits
establishing back-to-back, probe success **attempt 1 in 6.1 s** (was attempt 2, 13.5–14.7 s).
Soak was still healthy at last check — re-verify after ~30 min before fleet distribution.

## 3. Perf overhaul — measured

| Metric (S23, warm cache, wifi) | vc12 | this branch |
|---|---|---|
| "Running stiq" → `arti_start` | 5.4–5.5 s | **0.93 s** (early kick: TorSettingsStore load → cascade; prefs read first so a bridges-mode user never dials direct) |
| → `connected` (SOCKS usable) | 17.5 s (probe blocks) | **5.2 s** (probe deferred) |
| Reachability verdict | blocking, pre-connected | background `verified`/`transport-dead` (+6–15 s, non-blocking) |
| Cold bridge fetch worst case | 40–50 s serial | raced 0 s/2 s/4 s staggers, losers cancelled |

New contract: `verified` / `transport-dead` events (exactly one per lifecycle, always after
`connected`); TorManager `onReach()` + `installReach()`; App.tsx `deadRungs` session memory +
`pendingWarmSave` (warm cache written only on `verified`); startRelay `initComplete` guard +
one-shot reach handoff (`reachEnsured` ONLY — keying it on `allOnionAuthLoaded()` too would loop
at native-call speed; later credential changes stay owned by `reconnectActiveRelayRef`).

## 4. Arti-transition compatibility audit (user-requested)

Consumer-by-consumer, everything that must survive C-tor → Arti:

| Surface | Path | Verdict |
|---|---|---|
| Relay WS (feed + ALL scoped space subs + draws + enrollment + org-config) | StiqSocketModule raw socket → SOCKS5 user/pass → socks.rs `SocksAuthIsolation` | ✅ compatible — socks.rs reimplements `IsolateSOCKSAuth`; NO-AUTH refused so nothing de-isolates |
| HTTP over Tor (media, safebrowsing, push registration) | StiqHttpModule raw socket → same SOCKS auth pattern | ✅ compatible |
| Updater downloads | StiqUpdateNative, own circuitTag | ✅ compatible |
| `newCircuit()` | `hs_circ_pool().retire_all_circuits()` | ⚠️ heavier than C-tor NEWNYM (which was rate-limited daemon-side). JS-side `shouldRotateCircuit` cadence is the only limiter. Was a vicious cycle under the CBT bug; benign with the floor. Leave, watch. |
| `getHttpTunnelPort()` | No JS caller; StiqWebProxy falls back to reader-mode | ✅ known, documented gap (Arti has no HTTP front) |
| Dormancy | `setDormant/setActive` → `DormantMode::Soft/Normal`; foregroundLock arbitration; background-sync adoption | ✅ wiring verified end-to-end |
| Onion client-auth | KeyMgr keystore at descriptor-fetch time; NEW: live `installReach` (no restart — the C-tor "restart to load a key" rule was a ClientOnionAuthDir fossil) | ✅ improved |
| Onion-service PoW | arti `solve()` unbounded → vc12 120 s socks ceiling | ✅ mitigated |
| **CBT estimator vs circuit-per-stream workload** | — | ❌ **the incompatibility**; fixed (§2). Candidate upstream report to arti. |

App-layer findings from the same audit:

* **FIXED here** — `openGroup()` never tracked open-but-unjoined groups, so their scoped sub died
  permanently on any reconnect (`resubscribeGroups()` walked `joinedGroups` only) and never
  existed at all if `relay === null` at open time. Now: session `openGroups` set, union-ed in
  (`AppRuntime.ts`), mirroring `openChannels` exactly. Tests added (31/31 green).
* **OPEN (UX)** — a token DRAW that times out over Tor renders as the same "out of tokens" copy as
  a genuinely spent epoch quota (`BlindTokensExhausted` → `exhaustionReason`). Under any transport
  degradation this misleads users (it did today). Consider a distinct "couldn't reach your
  community to top up" message when `_lastDrawFailure` is a timeout.
* **OPEN (protocol)** — a private space whose kind-30079 key delivery never reached this device
  renders a legitimate-looking "No messages yet." (`decryptSpaceMessages` drops what it can't
  decrypt; `hydrateSpaceKeys` never re-requests). Needs a redelivery path; organizer-side work.
* `_scopedSubsSynced` clears on community switch; with the transport healthy + openGroups fix the
  stall window is now bounded by the next `onRelaySubscribed`.

## 5. Change set (this session, all on the branch, uncommitted at write time)

* `arti-ffi/src/lib.rs` — CBT floor override (§2); non-blocking probe (`spawn_verify`,
  `verify_gate` CAS, `finish_start`-first); `arti_install_auth`; `ERR_NOT_RUNNING`; logging
  comment documents the diagnostic recipe (env_filter costs ~+400 KB — local only).
* `arti-ffi/src/ffi.rs` — `InstallReachJson` + `parse_install_reach`; emission-order doc.
* `arti-ffi/src/jni_bridge.rs` — `artiInstallAuth` export.
* `StiqArtiModule.kt` — `installReach` @ReactMethod; `verified`/`transport-dead` event arms.
* `src/tor/types.ts, backend.ts, artiBackend.ts, TorManager.ts` — event union, `TorReachConfig`,
  optional `installReach`, `onReach`, transport-dead teardown (socks null, backend stop, offline).
* `src/tor/bridgeFetch.ts(+test)` — staggered race (21/21).
* `App.tsx` — 9-edit early-start wiring + reach-handoff predicate fix + `deadRungs`/warm-save.
* `src/app/AppRuntime.ts` — `openGroups` union fix.
* Tests: `artiBackend.test.ts` (mock fix + forward test), `TorManager.test.ts` (+8 for the new
  contract), `AppRuntime.groups.test.ts` (+3). Gates: tsc 0 errors; 54/54; 31/31.

## 6. Traps rediscovered / worth remembering

* Release builds keep RN console at `ReactNativeJS` but Rust tracing ships at INFO — the debug
  recipe in `arti_init_logging`'s comment is how you see circuit-level errors.
* `adb logcat` main buffer on this phone is flooded by bitchat's BLE broadcaster; always capture
  with `-s StiqArti:V ReactNativeJS:V` or dump early.
* The app is NOT debuggable → no `run-as`; you cannot read `app_ArtiState` (e.g. the persisted
  CBT state) off the device. Diagnose via scoped debug logging instead.
* `versionCode`/`versionName` were reverted to 12/"1.9-nnew" in the tree mid-session; the smoke
  build installed on R5CW41A60JP is stamped 13/"2.0-fastpath". Distribution naming is the
  operator's call; `adb install -r -d` handles the mismatch either way.

## 7. Next steps

1. Longer soak on-device (the old failure took ~20 min to decay; verify no recurrence, then a
   field pass: open spaces, post in a channel, draw tokens).
2. Decide fleet version stamp; rebuild if it changes (both ABIs — `.so` is gitignored, byte-compare,
   never trust timestamps).
3. Consider reporting the CBT/mobile interaction upstream to arti (10 ms floor + isolated-stream
   clients).
4. OPEN items in §4 (draw-timeout copy; 30079 redelivery).
