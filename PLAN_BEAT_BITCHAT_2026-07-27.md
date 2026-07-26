# Beating bitchat on speed and smoothness — 2026-07-27

**Branch:** `claude/beat-bitchat-perf` (worktree `D:\w\bbperf`)
**Trigger:** compare STIQ against [permissionlesstech/bitchat](https://github.com/permissionlesstech/bitchat),
then make ours faster and smoother.
**Scope decision (user, 2026-07-27):** APK bytes are **not** a goal. Take size wins only where they
fall out for free. The target is *felt* speed.

---

## What bitchat actually is

Not a competitor to STIQ's product. bitchat is an ephemeral messenger — geohash public rooms, DMs,
IRC-style commands, no accounts, no persistence, no moderation, no media. STIQ is a community
platform. On features it is not close.

But on the three clocks a user feels, bitchat wins today, and it is worth knowing exactly why.

### Measured, not guessed

| | bitchat-android | STIQ (`stiq-v1.5-linkdialog-081eb50-arm64.apk`) |
|---|---|---|
| Tor engine | `libarti_android.so` — **5.51 MB**, Guardian Project prebuilt Arti (Rust) | `libtor.so` 8.82 MB + `libgojni.so` (IPtProxy/Go) 23.15 MB = **31.97 MB** |
| APK | ~15 MB (their notes: *"self-compiled arti library reduces APK size from 150 MB to 15 MB"*) | 61.3 MB download / 67 MB uncompressed |
| UI | Kotlin + Jetpack Compose (native) | React Native + Hermes + reanimated |
| Offline | BLE mesh, 7-hop relay | none |
| Connect | unmeasured | **30–90 s** (`client/android/app/build.gradle:164`) |

### Where STIQ is decisively ahead

Their whole Tor configuration surface, from `info/guardianproject/arti/ArtiProxy.kt`:

```kotlin
ArtiNative.initialize(dataDir): Int
ArtiNative.startSocksProxy(port): Int
ArtiNative.stop(): Int
```

That is the entire API. Consequences:

- **No bridges, no pluggable transports.** In a censored network bitchat does not connect at all.
  STIQ has a 3-rung auto ladder (direct → bundled obfs4 → moat-fetched bridges) plus snowflake and
  WebTunnel.
- **No onion client auth.** STIQ ships v3 restricted discovery for npub-blind relay reach.
- **`enum TorMode { OFF, ON }`, defaulting to OFF.** STIQ's no-clearnet-fallback guarantee is
  structural — `getSocksProxy()` returns null unless a real circuit exists.
- **Bootstrap detected by grepping log strings** (`"Sufficiently bootstrapped"`, `"guard is
  usable"`). STIQ consumes structured control-port events.

**Verdict: bitchat is not better than STIQ. It is smaller and faster, and it buys that by not doing
the hard things.** The job is to keep the hard things and take the speed.

---

## Tracks

### C — the connect clock (the heart of this)

The 30–90 s connect is the single biggest felt gap. Nobody knew how that budget was *spent*, so
every optimisation would have been guesswork.

- **C1 — attribute the bootstrap. ✅ DONE.** `client/src/tor/bootstrapTiming.ts` turns the existing
  `bootstrapping` percent stream into a per-phase wall-clock breakdown (launch / dir-conn /
  consensus / descriptors / circuit / finalize), wired through `TorManager`. Every connect now logs
  `[tor] connect connected: 37.0s total · consensus 30.0s ← · …` and `getLastTiming()` exposes it.
  - Attribution rule: elapsed time is charged to the phase the daemon was **in**, not the one a
    sample announces it has reached. A `40%` line means descriptors are *starting*; the time before
    it belongs to the consensus fetch. Getting this backwards blames the wrong phase.
- **C2 — pre-seed the directory.** Once C1 says how much of the budget is consensus/descriptor
  fetch, ship a directory snapshot in the APK so a fresh install skips the cold fetch. Bounded by
  consensus validity, so it helps first-run most — exactly the first-impression case.
- **C3 — verify warm-start persistence.** Confirm the guard set and cached descriptors actually
  survive across launches; a warm connect should not be re-paying C2's cost.

### A — Arti, behind two hard gates

Since size is no longer a goal, Arti's case rests on **bootstrap speed** and on ending the C-tor EOL
treadmill (the 2026-07-10 outage was EOL tor 0.4.6.10 losing consensus for five days).

`client/arti-ffi/` already targets this and `artiBackend.ts` is written against the existing
`TorBackend` seam behind `USE_ARTI_BACKEND`. The seam work is done; the crate has never compiled.

- **A1 — fix the feature set. ✅ DONE.** `Cargo.toml` pinned `arti-client 0.28` with
  `["tokio","rustls","onion-service-client"]`. `HsClientDescEncKey` also requires **`keymgr`** and
  **`experimental-api`** — as written the crate could not have satisfied Gate 1 even if it had
  built. Both added.
- **A2 — resolve the pins. ✅ DONE.** `cargo fetch` succeeds: **417 crates**, `arti-client 0.28.0`,
  `tor-hsclient 0.28.0`, **`tor-keymgr 0.28.0`** (proving `keymgr` really does pull the keystore),
  `rustls 0.23.42`, `tokio 1.53.1`. `Cargo.lock` is committed, so the pins are no longer
  speculative.
- **A0 — toolchain. ⛔ BLOCKED, needs a decision.** NDK 26.1/27.1/27.2 are present at
  `D:\Programs\ndk`, and a stable MSVC Rust toolchain exists under `~/.rustup/toolchains/`. But:
  - the rustup **shim dir `~/.cargo/bin` is on PATH and empty** — a half-finished install, so
    `rustup` is not invocable and winget refuses to repair it (it believes 1.29.0 is installed);
  - **there is no host C linker at all** (gcc/clang/cl absent). Host proc-macro build scripts need
    one *even for an Android cross-build*, so this blocks the NDK path too. Under Git Bash rustc
    also picks up MSYS's `/usr/bin/link` coreutil instead of MSVC's linker.

  Cheapest fix is the GNU toolchain (`stable-x86_64-pc-windows-gnu`, ~300 MB, bundles its own
  MinGW linker) rather than multi-GB VS Build Tools. **This is a real install on the user's
  machine, so it is their call.** Full detail in `client/arti-ffi/build.sh`.
- **A3 — port `src/*.rs`.** Expect the first real compile to fail: every `arti-*` API name in the
  scaffold was written blind and is still PROVISIONAL. Resolving a lockfile does not validate code.
- **Gate 1 — onion client auth** against the real relay onion under restricted discovery. Arti
  1.7.0 stabilised restricted discovery and 1.8.0 added `arti hsc ctor-migrate`, which converts
  exactly the C-tor `<host>:descriptor:x25519:<BASE32>` credential `onionAuth.ts` already writes.
  **If this fails, Track A stops and nothing is deleted.**
- **Gate 2 — obfs4** through Arti's PT manager. Arti execs an external PT binary, so this decides
  IPtProxy's fate, not Arti's.

### D — the interaction clock

P0–P6 smoothness already landed. Deliberately small: stand up a frame-time harness so "smooth"
stops being a vibe, then fix only what it flags. No speculative re-optimisation.

### B — size (opportunistic only)

Not a goal. Noted so the wins are not lost:
- `libbarhopper_v3.so` — **4.72 MB** of ML Kit, pulled by `react-native-camera-kit@18` for QR
  scanning used on two screens.
- `classes.dex` 6.17 MB; `index.android.bundle` 4.03 MB.

---

## Already done, do not redo

The 2026-07-19 heaviness audit's cold-start findings **are implemented**: phase-split `init()` with
an early snapshot, `multiGet` batching, `swapActiveStore`/SQLCipher skipped when un-enrolled,
`FINALIZE_YIELD_EVERY` mirroring the `blind()` chunking, and the onboarding prefetch ladder.
