# HANDOFF — Arti migration / beat bitchat on speed (2026-07-27)

**Read this top to bottom before touching anything.** Written to be self-sufficient: assume the
reader has zero prior context. Companion doc `PLAN_BEAT_BITCHAT_2026-07-27.md` has the original
track breakdown; this file supersedes it wherever they disagree.

---

## 1. State

| | |
|---|---|
| Worktree | `D:\w\bbperf` (short path on purpose — worktree builds hit MAX_PATH) |
| Branch | `claude/beat-bitchat-perf`, based on `master @ 0c94b787` |
| Commits | **11**, tree clean |
| Merged / pushed? | **Neither.** |
| Test state | `npx jest src/tor` → **19 suites / 227 tests green**; `tsc --noEmit` clean; eslint clean |
| Device | `R5CW41A60JP` — Galaxy S23 Ultra, arm64-v8a, **Android 16 / SDK 36** |
| Flag state | `USE_ARTI_BACKEND = false` (shipped default). Arti is inert. |

Pushing needs the human — the agent shell cannot authenticate (GCM cannot prompt):

```
! git push -u origin claude/beat-bitchat-perf
```

---

## 2. Decisions the user made (do not relitigate)

1. **Size is not a goal.** *"I don't care much about the apk bytes size, this isn't a goal now, but
   take the wins if they are claimable. other then that, implement."* → the planned
   "circumvention-pack APK split" is **dead**. Arti's justification is bootstrap speed + ending the
   C-tor EOL treadmill, **not** bytes.
2. **Scope stays put.** Earlier they chose "beat them on speed/size/smoothness" over adding BLE mesh
   or iOS. **Do not add product features.**
3. **Arti ships regardless of the perf numbers.** *"I want to implement arti whether the targets
   were achieved or not, so we need to be 100% sure that everything is wired to the new engine."*
   → the old "Gate 1 / Gate 2, stop if they fail" design is superseded. Completeness of wiring is
   the bar.
4. **PT strategy: "Arti everywhere, ship lyrebird as lib\*.so first."** Keep bridges. Do **not**
   ship a direct-only Arti — losing obfs4/snowflake/webtunnel is treated as a wiring failure, not
   an acceptable trade.

---

## 3. Verified facts — do NOT re-derive these

### bitchat is not better than STIQ; it is smaller because it skips the hard parts

Its entire Tor config surface (`info/guardianproject/arti/ArtiProxy.kt`) is
`initialize(dataDir)` / `startSocksProxy(port)` / `stop()`. Consequences: **no bridges, no
pluggable transports, no onion client auth**; `enum TorMode { OFF, ON }` defaults to **OFF**;
bootstrap is detected by grepping log strings (`"Sufficiently bootstrapped"`, `"guard is usable"`).
In a censored network bitchat does not connect and STIQ does.

| | bitchat-android | STIQ (`stiq-v1.5-linkdialog-081eb50-arm64.apk`) |
|---|---|---|
| Tor native | `libarti_android.so` **5,507,752 B** (Guardian Project prebuilt Arti) | `libgojni.so` 23.15 MB (IPtProxy/Go) + `libtor.so` 8.82 MB = **31.97 MB**, 48% of a 67 MB APK |
| APK | ~15 MB | 61.3 MB download / 67 MB uncompressed |
| UI | Kotlin + Compose | React Native + Hermes |
| Offline | BLE mesh, 7 hops | none |
| Connect | unmeasured | **30–90 s** (`client/android/app/build.gradle:164`) |

### Repo facts that cost real time to establish

- **`GUIDED_AUTO_LADDER = true`** (`client/src/config.ts:84`) — the 3-rung ladder **ships**. The
  "ship-dark" comments in `ladder.ts` / `App.tsx` are **STALE**. Also `USE_ARTI_BACKEND = false`
  (:184), `ALLOW_CLEARNET_FALLBACK = false as const` (:239).
- **The 2026-07-19 heaviness audit is ALREADY IMPLEMENTED** — phase-split `init()`, `multiGet`
  batching, `swapActiveStore` skipped when `!enrolled`, `FINALIZE_YIELD_EVERY`, prefetch ladder.
  **Do not re-solve it.** (`FIRST_LAUNCH_HEAVINESS_AUDIT_2026-07-19.md` still claims "NOTHING
  implemented" — that line is stale.)
- **The JS layer is already tuned.** `FeedList` windowing is deliberate (`removeClippedSubviews`,
  `maxToRenderPerBatch 4`, `updateCellsBatchingPeriod 60`, `windowSize 7`, `initialNumToRender 5`);
  the connect cascade has a background-sync lock, dormancy, single-flight, network-change
  de-escalation, and parallel bridge priming at 5 s. **The remaining gap vs bitchat is structural
  (the native Tor engine), not JS.**
- `StiqTorModule.kt:~668` **always launches an obfs4 PT even in `direct` mode** — ~1.5 s settle plus
  an unused Go process on the happy path. It is a workaround for a TorService init stall (skipping
  it caused a 60 s no-GoLog hang). **Do not "clean it up" without a device.**

---

## 4. What landed (11 commits)

**Connect-clock instrumentation** — `f361ffda`, `1ab6f80a`
`client/src/tor/bootstrapTiming.ts`: pure leaf module (clock injected, no timers, no native) turning
the `bootstrapping` percent stream into per-phase wall-clock — `launch(0-4) / dir-conn(5-14) /
consensus(15-39) / descriptors(40-49) / circuit(50-89) / finalize(90-100)` — plus `mark()` instants
(`native-start`, `native-ready`, `first-progress`) that split the otherwise opaque `launch` phase.
Wired through `TorManager` as a pure observer; `getLastTiming()`; logs on every connect:

```
37.0s total · launch 14.0s ← · consensus 20.0s | native-start @0.2s, native-ready @12.6s, first-progress @13.9s
```

> **ATTRIBUTION RULE — do not "fix" this.** Time is charged to the phase the daemon was **IN**, not
> the one a sample announces it reached. A `40%` line means descriptors are *starting*, so the gap
> before it is consensus time. Reversing it blames the wrong phase.

**Engine-aware off-seam calls** — `abdce11f` (the actual "100% wired" fix)
`newCircuit` and `setDormant`/`setActive` read `NativeModules.StiqTor` **directly**, bypassing the
`TorBackend` seam. Flipping the flag would have left them `undefined` and **silently no-opping** —
NEWNYM stops rotating dead onion circuits, dormancy stops signalling; no error, no log, no failing
test. New `client/src/tor/daemonControl.ts` is one engine-aware accessor, single-sourced with
`createTorBackend()`, with **deliberately no cross-fallback** (Arti selected but absent → `undefined`,
never reach back to StiqTor). Exported from `./src/tor`.

**Arti manifest fixes** — `fabfff11`, `b84d8e55`
`arti-client` was missing four required features. Added `keymgr` + `experimental-api`
(`HsClientDescEncKey` / restricted-discovery client auth — without them the crate could not have
done members-only reach even if it compiled) and `bridge-client` + `pt-client` (without them Arti
cannot dial a bridge at all). Lockfile committed: **417 crates**, `arti-client 0.28.0`,
`tor-hsclient 0.28.0`, `tor-keymgr 0.28.0`, **`tor-ptmgr 0.28.0`**, `tor-guardmgr 0.28.0`,
`rustls 0.23.42`, `tokio 1.53.1`.

**Fail-closed safety fix** — `8f5774c8`
`arti_start` used to end with `emit("connected", 100, …)` **without constructing a TorClient,
installing the onion-auth key, or binding a SOCKS listener.** `connected` is what TorManager turns
into `'connected'` + a live `SocksProxy` that `requireTorTransport()` hands the whole app — so
flipping the flag would have made STIQ believe it had a circuit while pointing every socket at a
dead port. Now returns `ERR_BOOTSTRAP` with an explicit error.

**lyrebird PT build** — `b84d8e55`, `25cfff3b`
`client/arti-ffi/build-pt.sh` cross-compiles lyrebird → `libLyrebird.so` (16.54 MB, ELF64,
**Type: DYN** = PIE). Device-verified (§5).

**Docs** — `1e9dcfab`, `671968f6`, `74f0c7e8`, `23de5a1b` (this file + the wiring matrix).

---

## 5. Proven on hardware — feasibility is settled

**Android cross-build works.** `cargo build --target aarch64-linux-android` → 0 errors,
`Finished dev profile in 10m 37s`, real `libarti_mobile.so` (ELF64 aarch64, Android 21, NDK r27c).
The whole 417-crate Arti graph compiles here **without cargo-ndk**.

**lyrebird runs on the phone** (`/data/local/tmp`, `chmod 755`):

```
$ ./libLyrebird.so -version   →  lyrebird devel                                EXIT=0
$ TOR_PT_MANAGED_TRANSPORT_VER=1 TOR_PT_CLIENT_TRANSPORTS=obfs4 ./libLyrebird.so
  VERSION 1
  STATUS TYPE=version IMPLEMENTATION="lyrebird" VERSION="devel"
  CMETHOD obfs4 socks5 127.0.0.1:39599
  CMETHODS DONE                                                                EXIT=0
```

That is precisely the managed-PT protocol `tor-ptmgr` drives. **Both feasibility risks in "Arti
everywhere with bridges" are retired.** What remains is wiring.

> ⚠️ **"It compiles" does NOT validate the Arti API names.** Every `arti_*` call is still commented
> out, so the crate never touches arti-client. The provisional-API risk moves downstream to whoever
> writes §7.
>
> ⚠️ **The release `.so` measuring 0.26 MB is NOT a size win** — it is the linker dead-stripping the
> entire Arti tree because nothing references it. That figure and the 24.1 MB debug figure are both
> meaningless until the integration lands. Do not quote either.

---

## 6. The wiring matrix — "is everything on the new engine?"

Every path that reaches the Tor daemon. `✅` = engine-aware today.

| Path | Where | Status under `USE_ARTI_BACKEND=true` |
|---|---|---|
| start / stop / bootstrap events | `createTorBackend()` → `ArtiTorBackend` | ✅ flag-driven already |
| `newCircuit` (NEWNYM) | `App.tsx` → `getTorDaemonControl()` | ✅ **fixed** (was hardcoded `StiqTor`) |
| `setDormant` / `setActive` | `dormancy.ts` → `getTorDaemonControl()` | ✅ accessor fixed, **but StiqArti implements neither method** → `torDormant()` returns false, App.tsx falls back to force-kill teardown. Degrades loudly, but it is a real regression. **Add both `@ReactMethod`s.** |
| `getHttpTunnelPort` (WebView) | `StiqWebProxy` / `browserData.ts` | ⚠️ returns -1; Arti has no HTTP-CONNECT front. Full-page WebView proxy has no port. |
| `StiqTorNetworkChange` | `App.tsx:1906` | ❌ **StiqArti never emits it.** Wi-Fi↔cellular switches stop bouncing the relay; a dead circuit lingers until the ~90 s watchdog. |
| `StiqTorStatus` | `artiBackend.ts` | ✅ same event name, contract matches |
| Package registration | `MainApplication.kt` | ❌ **`StiqArtiPackage()` not in the list** → `NativeModules.StiqArti` undefined → degrades to `UnavailableTorBackend` (offline, safe, but Arti never runs) |
| Native lib load | `StiqArtiModule.kt:64` | ❌ `System.loadLibrary("arti_mobile")` + every `external fun` commented out |
| C ABI / JNI surface | `arti-ffi/src/lib.rs` | ❌ **only `arti_init_logging` has `#[no_mangle]`**; `arti_start`/`arti_stop`/`arti_set_callback`/`arti_http_port`/`arti_new_identity` are plain Rust `pub fn`. Verified with `llvm-nm -D` on the built `.so`. |

**The stub is five layers deep:** Rust logic → C ABI → Kotlin `external fun` → `loadLibrary` →
package registration. Every layer missing or commented out.

`StiqArtiModule.startTor` **does already fail closed** ("scaffold has no native lib … never
clearnet"), which is why flipping the flag today yields offline rather than a fake circuit.

---

## 7. What's LEFT — the critical path

### 7.1 ⭐ Write a SOCKS5 server (BLOCKS EVERYTHING ELSE)

`arti-client` **ships no SOCKS proxy** — it exposes `TorClient::connect()` only, and the `arti`
binary's proxy is not a stable library API. The entire app reaches Tor through a local SOCKS port,
so the C ABI, the Kotlin bridge, and any device test of Arti are all blocked behind this.

Tractable — we are its only client, so a minimal subset suffices:
- SOCKS5 greeting, no-auth method only.
- `CONNECT` only (no BIND/UDP).
- Address types: DOMAINNAME (**required** — `.onion` must be resolved *by Tor*, never locally) and
  IPv4/IPv6.
- Bridge the accepted `TcpStream` to `TorClient::connect((host, port))`, then copy bidirectionally.
- Bind `127.0.0.1:cfg.socks_port`; `0` → OS-assigned, and **read the actual bound port back**.
- Only emit `connected` once `accept()` is live (`lib.rs` §4 comment already says this).

### 7.2 Real Arti integration in `start_async`

1. `TorClientConfig` with `state_dir`/`cache_dir` under `cfg.data_dir`.
2. Install onion-auth into KeyMgr — `onion_auth::validate_entry()` only checks key *shape*;
   `install_into_keymgr` exists but is never called (dead-code warning proves it). **Fail closed**:
   an install error must abort the start, or an unauthorized client could connect.
3. `create_bootstrapped()` (or `create_unbootstrapped()` + `bootstrap_events()`), mapping
   `frac 0.0–1.0` → percent and driving `emit("bootstrapping", …)`.
4. `pt.rs`: stop returning `not_supported_in_spike`; configure `tor-ptmgr` with the PT binary at
   `applicationInfo.nativeLibraryDir + "/libLyrebird.so"` (**never** copy to `filesDir`).
5. `arti_new_identity()` — Arti has no global NEWNYM; use `retire_all_circuits()` / per-stream
   isolation. Document whether semantics match C-tor.

### 7.3 Export the C ABI

Add `#[no_mangle] pub extern "C"` wrappers for start/stop/set_callback/http_port/new_identity.
Verify with `llvm-nm -D --defined-only <so> | grep arti_`.

### 7.4 Kotlin

Uncomment `System.loadLibrary("arti_mobile")` + the `external fun`s; add `setDormant`/`setActive`
`@ReactMethod`s; emit `StiqTorNetworkChange`; **register `StiqArtiPackage()` in
`MainApplication.kt`**.

### 7.5 Other PTs

snowflake + webtunnel binaries, same `lib*.so` treatment as lyrebird (`build-pt.sh` is
parameterised by package path — extend it).

### 7.6 Device verification

`assembleRelease` → `adb install -r` → confirm: members-only onion reach (onion auth), obfs4 rung,
NEWNYM, dormancy, and read the `[tor] connect …` timing breakdown from logcat.

---

## 8. Traps — every one of these cost real time

1. **Never read a gate's exit code through a pipe.** `cmd | tail` returns *tail's* status. I did
   this and mis-reported a failed `cargo check` as passing. Redirect to a file, then `echo $?`.
2. **`backend.start()` must be called exactly ONCE.** Two observers attach to the same promise
   (`const started = …; started.then(m, m); started.catch(…)`). Calling `start()` twice launches two
   daemons. I hit this and caught it.
3. **`TorManager.test.ts` scripted clocks depend on connect()'s exact clock-read order**: timeline
   start → `native-start` mark → one read per `bootstrapping` → one read at settle. Adding a
   `now()` read shifts every script. Order is documented in the test file — keep it accurate.
4. The `bootstrapping` branch takes **one** clock reading shared by `mark()` and `sample()`.
5. `noUncheckedIndexedAccess` is on — no bare array indexing. Use `.at(-1)?` or a total helper.
6. **Test files that only use `require()` inside `isolateModules` need an explicit `export {}`** —
   otherwise TS treats them as scripts and their top-level types collide globally. `tsc` catches
   this; jest does not.
7. **Go: `-ldflags=-checklinkname=0` is REQUIRED** for lyrebird. Its `anet` dep `//go:linkname`s
   `net.zoneCache`; Go 1.23+ rejects it (`invalid reference to net.zoneCache` on go1.26.4).
8. **The PT output is an executable deliberately named `lib*.so`** so the packager puts it in
   `nativeLibraryDir`, the only exec-capable directory (app-data exec blocked since API 29; device
   is SDK 36). Never copy it to `filesDir`.
9. **adb + Git Bash**: `adb push src /data/local/tmp/x` silently retargets the destination to
   `C:/Program Files/Git/data/...` and still prints "1 file pushed". Use `MSYS_NO_PATHCONV=1`
   **and** a Windows-style source path (that setting also stops `/tmp/...` resolving).
10. **Empty `adb devices`** usually just needs `adb kill-server; adb start-server`. Check
    `Get-PnpDevice` for the USB composite device before concluding the cable is out.
11. `no-void` eslint warnings in `TorManager.ts`/`App.tsx` are **pre-existing at HEAD**.
12. **Never run two full jest suites at once**; the **MainScreen teardown leak is nondeterministic**.
    The two `__tests__/App*.tsx` suites are slow (~192 s) and can trip a 5 s render timeout on a
    cold cache — re-run warm before believing a failure.

---

## 9. Resume — copy-paste

```bash
cd D:/w/bbperf
# node_modules is junctioned from D:\stiq. If missing:
# cmd //c "mklink /J D:\w\bbperf\client\node_modules D:\stiq\client\node_modules"

cd D:/w/bbperf/client
npx jest src/tor > /tmp/j.log 2>&1; echo "EXIT=$?"; tail -5 /tmp/j.log   # 19 suites / 227 tests
npx tsc --noEmit -p tsconfig.json > /tmp/tc.log 2>&1; echo "EXIT=$?"
```

**Rust** (shims are at `~/.cargo/bin`; default toolchain is `stable-x86_64-pc-windows-gnu` 1.97.1,
which bundles its own MinGW linker):

```bash
export PATH="$HOME/.cargo/bin:$PATH"
```

**Android cross-build** (cargo-ndk will NOT install — `dlltool` missing while building
`windows-sys`; drive the NDK directly instead). Host `cargo check` also fails: `ring` needs a real
host C compiler and the bundled MinGW gcc is link-only. Build for Android, not host:

```bash
NDK="D:/Programs/ndk/27.2.12479018"
B="$NDK/toolchains/llvm/prebuilt/windows-x86_64/bin"
export PATH="$HOME/.cargo/bin:$PATH" ANDROID_NDK_HOME="$NDK"
export CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER="$B/aarch64-linux-android21-clang.cmd"
export CC_aarch64_linux_android="$B/aarch64-linux-android21-clang.cmd"
export AR_aarch64_linux_android="$B/llvm-ar.exe"
export RANLIB_aarch64_linux_android="$B/llvm-ranlib.exe"
cd D:/w/bbperf/client/arti-ffi
cargo build --target aarch64-linux-android > /tmp/a.log 2>&1; echo "EXIT=$?"
```

(minSdk is 24 — `android/build.gradle:4` — so API-21 clang is fine.)

**PT binary:**

```bash
ANDROID_NDK_HOME="D:/Programs/ndk/27.2.12479018" bash client/arti-ffi/build-pt.sh
# Go is NOT on PATH; the script adds /d/tools/go/bin itself.
```

**Device:**

```bash
export PATH="/d/Android/platform-tools:$PATH" MSYS_NO_PATHCONV=1
adb devices                      # if empty: adb kill-server; adb start-server
adb push "C:/real/windows/path/x" /data/local/tmp/x
```

**Android app build** (from `client/CLAUDE.md`): `npm run verify-deps` **first**, then
`cd client/android && ./gradlew assembleRelease` with `JAVA_HOME` on a JDK 17. Use **PowerShell**
for gradlew — git-bash `cmd //c` mangles paths. Bump `versionCode` **and** `versionName`.
⚠️ Worktree builds hit MAX_PATH — historically built from `D:\b`.

---

## 10. File map

| File | Role |
|---|---|
| `client/src/tor/bootstrapTiming.ts` + `.test.ts` | connect-clock attribution (new) |
| `client/src/tor/daemonControl.ts` + `.test.ts` | engine-aware off-seam accessor (new) |
| `client/src/tor/TorManager.ts` | timing wired in; `getLastTiming()`; `now`/`onTiming` options |
| `client/src/tor/index.ts` | `createTorBackend()` flag selection; re-exports `getTorDaemonControl` |
| `client/src/tor/artiBackend.ts` | Arti TorBackend twin (TS side is DONE + jest-green) |
| `client/arti-ffi/src/lib.rs` | **the stub** — fails closed; §7.1/7.2 work goes here |
| `client/arti-ffi/src/{ffi,onion_auth,pt}.rs` | JSON contract / key validation / PT (all stubs) |
| `client/arti-ffi/Cargo.toml` + `Cargo.lock` | features fixed; 417-crate graph pinned |
| `client/arti-ffi/build.sh` | Arti `.so` recipe + toolchain status header |
| `client/arti-ffi/build-pt.sh` | lyrebird → `libLyrebird.so` (new) |
| `client/android/.../StiqArtiModule.kt` | RN bridge — fails closed, JNI commented out |
| `client/android/.../MainApplication.kt` | **`StiqArtiPackage()` still unregistered** |

Related memory: `stiq-vs-bitchat-connect-clock.md`.
