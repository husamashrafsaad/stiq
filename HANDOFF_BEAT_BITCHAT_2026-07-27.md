# HANDOFF — beat bitchat on speed/smoothness (2026-07-27)

Self-contained. Assume the reader has **zero** prior context.

## State

| | |
|---|---|
| Worktree | `D:\w\bbperf` (short path deliberately — worktree builds hit MAX_PATH) |
| Branch | `claude/beat-bitchat-perf`, based on `master @ 0c94b787` |
| Commits | `f361ffda` connect-clock attribution · `1ab6f80a` launch-phase marks · `fabfff11` arti-ffi feature fix + lockfile |
| Tree | clean |
| Merged? | **NO.** Not merged, not pushed, not device-run. |
| Verified | `npx jest src/tor` → 18 suites / 221 tests green · `tsc --noEmit` clean · eslint clean |

**Pushing needs the human** — the agent shell cannot authenticate (GCM cannot prompt):
`! git push -u origin claude/beat-bitchat-perf`

## The decision that scopes everything

User, verbatim: *"I don't care much about the apk bytes size, this isn't a goal now, but take the
wins if they are claimable. other then that, implement."*

So: **APK size is NOT a goal.** This killed the planned "circumvention pack" APK split. Arti's
justification is now **bootstrap speed + ending the C-tor EOL treadmill**, not bytes. Earlier the
user also chose "beat them on speed/size/smoothness" over adding BLE mesh or iOS — **product scope
is unchanged, do not add features.**

## Verified facts — do NOT re-derive these

**bitchat is not better than STIQ. It is smaller because it does not do the hard things.**
Its entire Tor config surface (`info/guardianproject/arti/ArtiProxy.kt`) is
`initialize(dataDir)` / `startSocksProxy(port)` / `stop()`. Therefore no bridges, no pluggable
transports, no onion client auth; `enum TorMode { OFF, ON }` defaults to OFF; bootstrap is detected
by grepping log strings (`"Sufficiently bootstrapped"`, `"guard is usable"`). In a censored network
bitchat does not connect and STIQ does.

Measured (`stiq-v1.5-linkdialog-081eb50-arm64.apk` vs bitchat-android `main`):

| | bitchat | STIQ |
|---|---|---|
| Tor native | `libarti_android.so` **5,507,752 B** (Guardian Project prebuilt Arti) | `libgojni.so` 23.15 MB (IPtProxy/Go) + `libtor.so` 8.82 MB = **31.97 MB**, 48% of a 67 MB APK |
| APK | ~15 MB | 61.3 MB download / 67 MB uncompressed |
| UI | Kotlin + Compose | React Native + Hermes |
| Connect | unmeasured | **30–90 s** — stated in `client/android/app/build.gradle:164` |

Also established:
- **`GUIDED_AUTO_LADDER = true`** (`client/src/config.ts:84`) — the 3-rung ladder **ships**. The
  "ship-dark" comments in `ladder.ts` and `App.tsx` are **STALE**. `USE_ARTI_BACKEND = false`
  (:184), `ALLOW_CLEARNET_FALLBACK = false as const` (:239).
- **The 2026-07-19 heaviness audit is ALREADY IMPLEMENTED.** Phase-split `init()` with an early
  snapshot, `multiGet` batching, `swapActiveStore`/SQLCipher skipped when `!enrolled`,
  `FINALIZE_YIELD_EVERY` mirroring the `blind()` chunking, onboarding prefetch ladder.
  **Do not re-solve it.** (`FIRST_LAUNCH_HEAVINESS_AUDIT_2026-07-19.md` still says "NOTHING
  implemented" — that line is stale.)
- **The JS layer is already tuned.** `FeedList` FlatList windowing is deliberate
  (`removeClippedSubviews`, `maxToRenderPerBatch 4`, `updateCellsBatchingPeriod 60`,
  `windowSize 7`, `initialNumToRender 5`); the connect cascade has a background-sync lock,
  dormancy (SIGNAL DORMANT/ACTIVE rather than kill/restart), single-flight, network-change
  de-escalation, and parallel bridge priming at 5 s. **The remaining gap vs bitchat is structural
  (the native Tor engine), not JS.**
- Arti 1.7.0 stabilised onion **restricted discovery**; Arti 1.8.0 added `arti hsc ctor-migrate`,
  which converts exactly the C-tor credential shape `onionAuth.ts` writes
  (`<host>:descriptor:x25519:<BASE32>`) into Arti's keystore. Gate 1 looks reachable.

## What landed

**`client/src/tor/bootstrapTiming.ts` (+ `.test.ts`)** — pure leaf module (clock injected, no
timers, no native, jest-testable with zero fake timers) that turns the existing `bootstrapping`
percent stream into per-phase wall-clock across tor's real milestones:
`launch(0-4) / dir-conn(5-14) / consensus(15-39) / descriptors(40-49) / circuit(50-89) / finalize(90-100)`.
Plus `mark()`/`marks()` named instants. Output:

```
37.0s total · launch 14.0s ← · consensus 20.0s | native-start @0.2s, native-ready @12.6s, first-progress @13.9s
```

> **ATTRIBUTION RULE — do not "fix" this.** Elapsed time is charged to the phase the daemon was
> **IN**, not the one a sample announces it has reached. A `40%` line means descriptors are
> *starting*, so the gap before it belongs to the consensus fetch. Reversing it shifts blame one
> phase late and points the optimisation at the wrong code.

**`client/src/tor/TorManager.ts`** — wired as a pure observer. Timeline starts before the teardown
barrier (so `FIRST_PROGRESS_GRACE_MS`'s ~12 s of dead time is charged honestly), samples on each
`bootstrapping`, freezes on settle **including failures**, and exposes `getLastTiming()`. New
options: `now?: () => number` and `onTiming?(timeline, outcome)`. A throwing `onTiming` cannot
break a connect.

**`client/arti-ffi/Cargo.toml`** — added `keymgr` + `experimental-api`. `cargo fetch` now resolves:
**417 crates**, `arti-client 0.28.0`, `tor-hsclient 0.28.0`, **`tor-keymgr 0.28.0`**,
`rustls 0.23.42`, `tokio 1.53.1`. `Cargo.lock` **committed**; `client/arti-ffi/target/` gitignored.

## ⚠️ Arti reality check — the scaffold is a STUB, not a port job

Read `client/arti-ffi/src/lib.rs` before estimating anything. Every substantive step in
`start_async` is a `TODO(arti-api)` comment. **No `TorClient` is ever constructed** (the field is
commented out of `Handle`), the onion-auth key is *validated but never installed*, and no SOCKS
listener is ever bound. Despite that, the function used to end with:

```rust
emit("connected", 100, "Connected", socks_port as i32, "");
```

**It reported `connected` without starting Tor.** That is not a harmless stub: `connected` is what
TorManager turns into ConnectionState `'connected'` + a live `SocksProxy`, which
`requireTorTransport()` then hands to the whole app. Flipping `USE_ARTI_BACKEND` against it would
have made STIQ believe it had a circuit while pointing every socket at a dead port — silently
violating the app's one safety invariant. **Now fixed: `arti_start` fails closed with
`ERR_BOOTSTRAP`.** Do not delete that block without implementing steps 3–5 *and* the tests.

What is genuinely missing, hardest first:

1. **A SOCKS5 server.** `arti-client` does **not** ship one — it exposes `TorClient::connect()`
   only. The `arti` binary's proxy is not a stable library API. This must be written: SOCKS5
   handshake + CONNECT + address types, bridged to `TorClient::connect()`. Tractable (we are the
   only client of it) but it is real code, and **everything else is blocked behind it** because
   the entire app reaches Tor through a local SOCKS port.
2. **Pluggable transports — DECIDED, and the binary now builds.** User's call (2026-07-27):
   *"Arti everywhere, ship lyrebird as lib\*.so first"* — i.e. do it properly, keep bridges, do not
   ship a direct-only Arti.
   - ✅ `arti-client` features `bridge-client` + `pt-client` added; `tor-ptmgr 0.28.0` and
     `tor-guardmgr 0.28.0` are in the lockfile, so Arti *can* drive a PT.
   - ✅ `client/arti-ffi/build-pt.sh` cross-compiles lyrebird → **`libLyrebird.so`, 16.54 MB,
     ELF64 / Type: DYN / AArch64** (DYN = PIE, which Android requires; the script hard-fails
     otherwise). Two traps are baked in: `-ldflags=-checklinkname=0` (lyrebird's `anet` dep
     `//go:linkname`s `net.zoneCache`, which Go 1.23+ rejects — fails on go1.26.4 without it), and
     the fact that the output is an **executable deliberately named `lib*.so`** so the packager
     puts it in the one directory Android keeps executable (`nativeLibraryDir`); app-data exec has
     been blocked since API 29.
   - ✅ **DEVICE-VERIFIED on `R5CW41A60JP` (S23 Ultra, arm64-v8a, Android 16 / SDK 36).** Pushed to
     `/data/local/tmp`, `chmod 755`, and executed natively:
     ```
     $ ./libLyrebird.so -version        →  lyrebird devel        EXIT=0
     $ TOR_PT_MANAGED_TRANSPORT_VER=1 TOR_PT_CLIENT_TRANSPORTS=obfs4 ./libLyrebird.so
       VERSION 1
       STATUS TYPE=version IMPLEMENTATION="lyrebird" VERSION="devel"
       CMETHOD obfs4 socks5 127.0.0.1:39599
       CMETHODS DONE                                              EXIT=0
     ```
     That is precisely the managed-PT protocol `tor-ptmgr` drives — obfs4 offered as a local
     SOCKS5 endpoint. **The PT strategy is proven on real hardware**; what remains is wiring, not
     feasibility.
   - ⬜ Still to do: `pt.rs` must stop returning not-supported and instead configure Arti's PT
     manager with `applicationInfo.nativeLibraryDir + "/libLyrebird.so"` (**never** copy it to
     `filesDir` — not executable), plus snowflake/webtunnel binaries for the other two rungs.

   > adb trap: Git Bash mangles device paths. `adb push src /data/local/tmp/x` silently rewrites
   > the destination to `C:/Program Files/Git/data/...`. Use `MSYS_NO_PATHCONV=1` **and** give the
   > host-side source as a real Windows path, since that same setting stops `/tmp/...` resolving.
   > Also: `adb devices` returning an empty list usually just needs `adb kill-server;
   > adb start-server` — check `Get-PnpDevice` for the USB composite device before assuming the
   > cable is out.
3. **Onion client auth install.** `validate_entry()` only checks the key's shape; nothing registers
   it with KeyMgr. The `keymgr` + `experimental-api` features are now enabled, so the API is
   reachable.
4. **Bootstrap event bridging** — `create_bootstrapped()` / `bootstrap_events()` → `emit(...)`.
5. **No global NEWNYM.** Arti has no C-tor-style NEWNYM; the analogue is per-stream isolation plus
   retiring circuits. `arti_new_identity()` is empty. (`lib.rs` admits App.tsx's `newCircuit` was
   "NOT rewired for Arti in this spike" — **that part is now done**, see the seam fix above.)
6. **No HTTP CONNECT port.** Arti exposes SOCKS only; `arti_http_port()` returns -1, so the
   full-page WebView path has no proxy.

### Wiring matrix — "is everything on the new engine?"

Audited every path that reaches the Tor daemon. `✅` = engine-aware today.

| Path | Where | Status under `USE_ARTI_BACKEND=true` |
|---|---|---|
| start / stop / bootstrap events | `createTorBackend()` → `ArtiTorBackend` | ✅ already flag-driven |
| `newCircuit` (NEWNYM) | `App.tsx` → `getTorDaemonControl()` | ✅ **fixed this session** (was hardcoded `StiqTor`) |
| `setDormant` / `setActive` | `dormancy.ts` → `getTorDaemonControl()` | ✅ accessor fixed, **but StiqArti does not implement either method** → `torDormant()` returns false and App.tsx falls back to force-kill teardown. Degrades loudly, not silently, but it *is* a real regression: cold restart instead of idling. **Must add both @ReactMethods.** |
| `getHttpTunnelPort` (WebView) | `StiqWebProxy` / `browserData.ts` | ⚠️ StiqArti returns `lastHttpPort` = -1. Arti has no HTTP-CONNECT front. WebView full-page proxy has no port. |
| `StiqTorNetworkChange` event | `App.tsx:1906` `DeviceEventEmitter` | ❌ **StiqArti never emits it.** Wi-Fi↔cellular switches would stop bouncing the relay, so a dead circuit lingers until the ~90 s watchdog. |
| `StiqTorStatus` event | `artiBackend.ts` | ✅ same event name, contract matches |
| Native module registration | `MainApplication.kt` | ❌ **`StiqArtiPackage()` is NOT in the packages list.** `NativeModules.StiqArti` would be undefined, so `createTorBackend()` degrades to `UnavailableTorBackend` — offline, never clearnet, but Arti would simply never run. |
| Native lib load | `StiqArtiModule.kt:64` | ❌ `System.loadLibrary("arti_mobile")` and every `external fun` are commented out. |
| **C ABI / JNI surface** | `arti-ffi/src/lib.rs` | ❌ **Only `arti_init_logging` carries `#[no_mangle]`.** `arti_start`, `arti_stop`, `arti_set_callback`, `arti_http_port`, `arti_new_identity` are plain Rust `pub fn` with no C ABI, so they are not callable over JNI at all. Verified with `llvm-nm -D` on the built `.so`: `arti_init_logging` is the sole exported `arti_*` symbol. |

So the stub is five layers deep: Rust logic → C ABI exports → Kotlin `external fun` → `loadLibrary`
→ package registration. Every one of them is missing or commented out.

### ✅ The toolchain is PROVEN — the Android cross-build works

`cargo build --target aarch64-linux-android` **succeeded**: 0 errors, 4 dead-code warnings,
`Finished dev profile in 10m 37s`, producing a real
`target/aarch64-linux-android/debug/libarti_mobile.so` — *ELF 64-bit LSB shared object, ARM aarch64,
for Android 21, built by NDK r27c*, **24.1 MB** unstripped debug.

This was the single biggest unknown and it is now closed: the whole 417-crate Arti graph
(arti-client + tor-hsclient + tor-keymgr + rustls + ring) cross-compiles for Android on this
machine, with `keymgr` and `experimental-api` enabled.

**But "it compiles" does NOT validate the Arti API names.** Every `arti_*` call is still commented
out, so nothing in the crate actually touches arti-client yet. The provisional-API risk is
undiminished — it just moves to whoever writes steps 3–5.

### Toolchain — mostly fixed, one gap left

`StiqArtiModule.startTor` **does already fail closed** ("scaffold has no native lib … never
clearnet"), which is why flipping the flag today yields offline rather than a fake circuit.

### Toolchain — mostly fixed, one gap left

- ✅ rustup repaired via `rustup-init.exe -y --no-modify-path --profile minimal --default-toolchain
  stable-x86_64-pc-windows-gnu`. Shims restored; `rustc`/`cargo` **1.97.1**, `rustup` 1.29.0.
  The GNU toolchain bundles its own MinGW linker, which is why it was chosen over multi-GB VS
  Build Tools.
- ✅ Android targets added: `aarch64-linux-android`, `armv7-linux-androideabi`.
- ❌ `cargo install cargo-ndk` **fails**: `error calling dlltool 'dlltool.exe': program not found`
  while compiling `windows-sys`, even with rustlib's `self-contained/` on PATH.
- ❌ Host `cargo check` **fails**: `ring`'s build script needs a real host C compiler; the bundled
  MinGW gcc is link-only (`cc-rs … command did not execute successfully`).
- ➡️ **Workaround in use: skip cargo-ndk and cross-compile directly**, since for the Android target
  `ring` builds with NDK clang. Set `CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER`,
  `CC_aarch64_linux_android`, `AR_aarch64_linux_android`, `RANLIB_aarch64_linux_android` to
  `D:/Programs/ndk/27.2.12479018/toolchains/llvm/prebuilt/windows-x86_64/bin/…`
  (`aarch64-linux-android21-clang.cmd`, `llvm-ar.exe`, `llvm-ranlib.exe`) and run
  `cargo build --target aarch64-linux-android`. minSdk is 24, so API-21 clang is fine.

## Traps — these cost real time

1. **`backend.start()` must be called exactly ONCE.** Two observers are attached to the same
   promise (`const started = ...; started.then(m, m); started.catch(...)`). Calling `start()` twice
   launches two daemons. I hit this and caught it.
2. **`TorManager.test.ts` scripted clocks depend on connect()'s exact clock-read order**: timeline
   start → `native-start` mark → one read per `bootstrapping` → one read at settle. Adding a
   `now()` read shifts every script. The order is documented in the test file — keep it accurate.
3. The `bootstrapping` branch takes **one** clock reading shared by `mark()` and `sample()`. Two
   reads double-consume an injected clock.
4. `noUncheckedIndexedAccess` is on — no bare array indexing. Use `.at(-1)?` / a total helper.
5. The `no-void` eslint warning in `TorManager.ts` is **pre-existing at HEAD**, not ours.
6. **Never read a gate's exit code through a pipe** (`| head`/`| tail` returns the pipe's status).
   Redirect to a file, then echo `$?`.
7. `StiqTorModule.kt:~668` **always launches an obfs4 PT even in `direct` mode** — a ~1.5 s settle
   plus an unused Go process on the happy path. It is a **workaround** for a TorService init stall
   (skipping it caused a 60 s no-GoLog hang). **Do not "clean it up" without a device.**

## Resume — copy-paste

```bash
cd D:/w/bbperf                      # already a worktree; node_modules is junctioned from D:\stiq
# if the junction is missing:
# cmd //c "mklink /J D:\w\bbperf\client\node_modules D:\stiq\client\node_modules"

cd D:/w/bbperf/client
npx jest src/tor > /tmp/j.log 2>&1; echo "EXIT=$?"; tail -5 /tmp/j.log     # 18 suites / 221 tests
npx tsc --noEmit -p tsconfig.json > /tmp/tc.log 2>&1; echo "EXIT=$?"
```

Rust (the shims are broken — invoke the toolchain directly):

```bash
export PATH="$HOME/.rustup/toolchains/stable-x86_64-pc-windows-msvc/bin:$PATH"
export CARGO_HOME="$HOME/.cargo"
cd D:/w/bbperf/client/arti-ffi && cargo fetch     # works; `cargo check` does NOT (see below)
```

**Never run two full jest suites at once** (flaky under parallel load), and note the
**MainScreen teardown leak is nondeterministic** — one clean control run proves nothing.

## ⛔ The open decision (needs the human)

**Nothing Rust can COMPILE on this host.**
- Android NDK: **present** — 26.1.10909125 / 27.1.12297006 / 27.2.12479018 under `D:\Programs\ndk`
  (`ANDROID_HOME=D:\Programs`).
- Rust: a `stable-x86_64-pc-windows-msvc` toolchain exists under `~/.rustup/toolchains/` and its
  `cargo`/`rustc` run (1.97.0), **but `C:\Users\husam\.cargo\bin` is on PATH and EMPTY** — a
  half-finished install, so `rustup` itself is not invocable, and winget believes
  `Rustlang.Rustup 1.29.0` is installed so it refuses to repair.
- **No host C linker**: gcc/clang/cl all absent. `cargo check` dies with
  *"linking with `link.exe` failed … install Visual Studio build tools"*. Under Git Bash rustc
  picks up MSYS's `/usr/bin/link` coreutil, which is **not** MSVC's linker. Host proc-macro build
  scripts need a host linker **even for an Android cross-build**, so this blocks the NDK path too.

Two ways out, cheapest first:
- **(a)** repair rustup (uninstall+reinstall, or run `rustup-init.exe`), then
  `rustup toolchain install stable-x86_64-pc-windows-gnu` — ~300 MB, bundles its own MinGW linker.
- **(b)** Visual Studio Build Tools, "Desktop development with C++" workload — multi-GB.

Full detail is baked into `client/arti-ffi/build.sh`'s header.

## Next actions, in order

1. **Run the app once on a device.** The instrumentation produces nothing until it does. One launch
   yields the breakdown that says whether the 30–90 s is consensus fetch, descriptors, or the
   native launch — and therefore whether Arti is worth the toolchain fight. Grep logcat for
   `[tor] connect`.
2. **Decide (a) or (b) above** if Arti is worth it.
3. **Then Track A gates** (see `PLAN_BEAT_BITCHAT_2026-07-27.md`): port `src/*.rs` — every `arti-*`
   API name there was written blind and is still PROVISIONAL; resolving a lockfile does **not**
   validate code, so expect the first compile to fail there. **Gate 1** = onion client auth against
   the real relay onion under restricted discovery; if it fails, stop and delete nothing.
   **Gate 2** = obfs4 through Arti's PT manager (Arti execs an external PT binary, so this decides
   IPtProxy's fate, not Arti's).
4. **C2** — pre-seed a directory snapshot in the APK so a fresh install skips the cold consensus
   fetch. Only worth it if step 1 says consensus dominates.
5. **Track D** — frame-time harness, so "smooth" stops being a vibe. Deliberately last; P0–P6
   already landed and nothing should be re-optimised speculatively.

Related memory: `stiq-vs-bitchat-connect-clock.md` in the user's memory dir.
