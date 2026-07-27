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
| Commits | **16**, tree clean |
| Merged / pushed? | **Neither.** |
| TS test state | `npx jest src/tor` → **19 suites / 227 tests green**; `tsc --noEmit` clean; eslint 0 errors |
| Rust state | `cargo check --target aarch64-linux-android --all-targets` → **0 errors, 0 warnings** |
| Rust test state | **WRITTEN AND BUILT, NEVER RUN.** No host C compiler; see §7.6 |
| Kotlin state | `./gradlew assembleRelease` → **BUILD SUCCESSFUL** |
| **APK** | **`stiq-arti-4d0905c8-arm64.apk`** at the repo root — 35 MB, versionCode 7, versionName `1.6-arti-test` |
| Device | `R5CW41A60JP` — Galaxy S23 Ultra, arm64-v8a, **Android 16 / SDK 36**. **Not attached**, so the APK is UNINSTALLED and UNTESTED |
| Flag state | ⚠️ **`USE_ARTI_BACKEND = true`** — this tree builds an Arti build. Do not merge that line. |

**What is in the APK** (`unzip -l` verified): `lib/arm64-v8a/libarti_mobile.so` (5.6 MB) and
`lib/arm64-v8a/libLyrebird.so` (17.3 MB), with `android:extractNativeLibs=true` in the merged
manifest — the last of which is what makes the PT binary executable at all (§7.4).

It still also carries `libgojni.so` (24.3 MB) and `libtor.so` (9.25 MB): the C-tor stack is packaged
even though Arti is the live engine, because StiqTorModule is still registered and the gradle deps
still pull the AARs. Removing them is the ~33 MB that becomes claimable once Arti graduates.

The armeabi-v7a and universal APKs were **deleted after the build**: only the arm64
`libarti_mobile.so` was compiled, so with the flag on those two would install and then sit
permanently offline. Build the v7a Rust target before distributing anything but arm64.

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

## 4. What landed (14 commits)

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
dead port. Returned `ERR_BOOTSTRAP` with an explicit error until the real path landed below.

**lyrebird PT build** — `b84d8e55`, `25cfff3b`
`client/arti-ffi/build-pt.sh` cross-compiles lyrebird → `libLyrebird.so` (16.54 MB, ELF64,
**Type: DYN** = PIE). Device-verified (§5).

**The Arti backend itself** — `4a68369b` (SOCKS + bootstrap + onion auth), `d8a1564c` (bridges + PT)
`start_async` is real: config → keystore → `create_unbootstrapped` → onion-auth install → bootstrap
with a progress pump → SOCKS bind → `connected`. `arti_stop`, `arti_set_dormant` and
`arti_new_identity` are real too. **Compiles for `aarch64-linux-android`, 0 errors, 0 warnings.**

New `client/arti-ffi/src/socks.rs` — RFC 1928 CONNECT + RFC 1929 user/pass, bridged to
`TorClient::connect_with_prefs`. arti-client ships no proxy, and the local SOCKS port is the app's
only seam to Tor, so this had to exist before anything else could be built or tested.

> ⚠️ **THE SOCKS AUTH METHOD IS A SAFETY PROPERTY.** `StiqSocketModule` sends `05 02 00 02` —
> NO-AUTH *and* USER/PASS — and accepts whichever the server picks, relying on C-tor's
> `IsolateSOCKSAuth` to give each session its own circuit. **Arti has no equivalent.** Answering
> NO-AUTH leaves the Kotlin client perfectly happy while every relay session in the app quietly
> shares one circuit: no error, no log, no failing test. `select_auth_method` therefore prefers
> USER/PASS, and the credential pair becomes an `IsolationHelper` — same credentials may share a
> circuit, different ones never may. **Do not "simplify" that ordering.**

Also: `reply_code_for` maps Arti's `ErrorKind` onto Tor proposal-304 reply bytes, so
`SocksReply.kt`'s retry policy (`0xF1/0xF4/0xF5/0xF6` permanent) keeps working — and STIQ gets
"missing client auth" vs "wrong client auth" unconditionally, where C-tor needs `ExtendedErrors`.

`onion_auth.rs` decodes and **installs** the x25519 secret
(`insert_service_discovery_key(KeystoreSelector::Primary, hsid, sk)`), so members-only reach works
instead of failing closed. `pt.rs` configures bridges + points tor-ptmgr at `libLyrebird.so`.

**Docs** — `1e9dcfab`, `671968f6`, `74f0c7e8`, `23de5a1b`, `7bb8b734` (this file + the wiring matrix).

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
everywhere with bridges" are retired.**

> ⚠️ **The 0.26 MB release `.so` was EMPTY, and that mattered.** It was the linker dead-stripping
> the entire Arti tree, because the cdylib exports only `arti_init_logging` and nothing referenced
> any of the 417 crates. Both that figure and the 24.1 MB debug one are meaningless — do not quote
> either. It also **hid a link failure**: the first link that genuinely reaches arti code (the test
> binary) died on `ld.lld: unable to find library -lsqlite3`. Android has a `libsqlite3.so` on
> device, but the NDK exposes no stub to link against. Fixed with the `static-sqlite` feature.
>
> ⚠️ **Two sqlite copies will share the process.** `static-sqlite` compiles sqlite into
> `libarti_mobile.so`, and op-sqlite already loads SQLCipher, which exports the same `sqlite3_*`
> names. Before this ships, give the `.so` a linker version script exporting only `arti_*` — that
> fixes the cross-binding risk and shrinks the library. Do it when the C ABI is exported (§7.3).
>
> **The API names are no longer provisional.** They were read out of the vendored
> `arti-client 0.28.0` source under `~/.cargo/registry/src/index.crates.io-*/` and are
> compiler-checked. Read that source rather than guessing; it is what made the first `cargo check`
> pass. What is *not* proven is behaviour — nothing has bootstrapped a circuit yet.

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
| C ABI / JNI surface | `arti-ffi/src/lib.rs` | ❌ **only `arti_init_logging` has `#[no_mangle]`**; `arti_start`/`arti_stop`/`arti_set_callback`/`arti_http_port`/`arti_new_identity`/`arti_set_dormant` are plain Rust `pub fn`. Verify with `llvm-nm -D` on the built `.so`. |

**Rust logic is done; the stub is now three layers deep:** C ABI → Kotlin `external fun` +
`loadLibrary` → package registration.

`StiqArtiModule.startTor` **does already fail closed** ("scaffold has no native lib … never
clearnet"), which is why flipping the flag today yields offline rather than a fake circuit.

---

## 7. What's LEFT — the critical path

### 7.1 ✅ DONE — the SOCKS5 server (`socks.rs`, `4a68369b`)

RFC 1928 CONNECT + RFC 1929 user/pass, DOMAINNAME so `.onion` resolves inside Tor, loopback bind
with the OS-assigned port read back, credential-derived circuit isolation, Arti `ErrorKind` mapped
onto proposal-304 reply bytes. See the warning in §4 about the auth method before touching it.

### 7.2 ✅ DONE — Arti integration in `start_async` (`4a68369b`, `d8a1564c`)

Config (state/cache dirs, fs-mistrust disabled for Android, onion addrs + keystore explicit),
onion-auth installed into the keystore, `create_unbootstrapped` + `bootstrap_events` progress pump,
bridges + `libLyrebird.so` via tor-ptmgr, `connected` only after the listener accepts.
`arti_set_dormant` → `DormantMode::Soft`; `arti_new_identity` → `hs_circ_pool().retire_all_circuits()`.

### 7.3 ✅ DONE — the JNI surface + version script (`4d0905c8`)

`jni_bridge.rs` exports `Java_com_stiq_client_StiqArtiModule_*` directly, so Kotlin's `external fun`s
bind with no C shim. `llvm-nm -D --defined-only` on the release `.so` shows **exactly six symbols**,
all JNI entry points — the `arti-mobile.map` version script (attached by `build.rs`) hides the rest.

That is a correctness fix, not a size one: `static-sqlite` compiles a full sqlite3 into this library
and op-sqlite already loads SQLCipher, which exports the same `sqlite3_*` names. With default
visibility the dynamic linker may cross-bind them.

> ⚠️ The JNI names are load-bearing and **nothing checks them at build time**. Rename the Kotlin
> class, move the package, or rename a method, and the build stays green and throws
> `UnsatisfiedLinkError` on first call.

### 7.4 ✅ DONE — Kotlin (`4d0905c8`)

`StiqArtiModule` implements startTor/stopTor/newCircuit/setDormant/setActive/getHttpTunnelPort/
getNetworkClass plus the default-network monitor that emits `StiqTorNetworkChange`. It passes
`nativeLibDir` (`applicationInfo.nativeLibraryDir`) in the config JSON — `pt.rs` needs it, and the TS
`TorStartConfig` deliberately does not carry it. `StiqArtiPackage()` is registered in
`MainApplication.kt`.

`libarti_mobile.so` loads **lazily on the first startTor()**, not in a static initialiser: it is
5.3 MB, and with the flag off the module is registered but never driven.

> ⚠️ **`useLegacyPackaging = true` is now set explicitly in `app/build.gradle`, and must stay set.**
> tor-ptmgr spawns lyrebird as a *process*, and since API 29 `nativeLibraryDir` is the only
> exec-capable directory — which holds real files only when the installer extracts them. AGP's
> default for `minSdk >= 23` is the opposite of what the old comment assumed. Had it stayed
> implicit, the app would connect fine on the direct rung and silently lose every bridge, i.e. break
> only for users in a censored network. Verified in the built APK:
> `aapt2 dump xmltree` → `android:extractNativeLibs=true`.

### 7.5 Other PTs

snowflake + webtunnel binaries, same `lib*.so` treatment as lyrebird (`build-pt.sh` is parameterised
by package path — extend it). Until then `pt.rs` rejects those transports with
"no bundled PT binary yet", so the ladder loses two rungs under Arti.

### 7.6 ⭐ RUN IT ON THE DEVICE (the only thing left)

**The unit tests have never run.** There is no host C compiler on this machine — `ring` compiles C,
and rust-mingw's bundled gcc is link-only and says so in its own `GCC-WARNING.txt` (it dies on
`cc1`). So `cargo test` with no `--target` cannot work. Cross-compile and run on the phone instead:

```bash
cargo test --target aarch64-linux-android --no-run     # prints the binary path
MSYS_NO_PATHCONV=1 adb push 'D:\w\bbperf\client\arti-ffi\target\aarch64-linux-android\debug\deps\arti_mobile-<hash>' /data/local/tmp/artitest
adb shell chmod 755 /data/local/tmp/artitest && adb shell /data/local/tmp/artitest
```

(`/data/local/tmp` is exec-able for the shell user; app-data dirs are not. The binary is ~144 MB
unstripped debug — fine there.)

The APK is already built and waiting at the repo root:

```bash
export PATH="/d/Android/platform-tools:$PATH"
adb devices                                     # if empty: adb kill-server; adb start-server
adb install -r stiq-arti-4d0905c8-arm64.apk     # add -d if a plain -r errors
adb logcat -c && adb logcat | grep -E "StiqArti|\[tor\]"
```

Confirm, in this order — each one is a distinct layer, and the first failure tells you which:

| # | What to look for | If it fails |
|---|---|---|
| 1 | No `UnsatisfiedLinkError` in logcat on first connect | a JNI symbol name drifted (§7.3) |
| 2 | `bootstrapping` percentages climb | Arti reached the directory system |
| 3 | `connected` with a non-zero SOCKS port | the SOCKS listener bound |
| 4 | The relay WebSocket actually opens | members-only reach — the keystore install worked |
| 5 | Switch to the obfs4 rung; lyrebird appears in `ps` | the PT exec path / extractNativeLibs |
| 6 | Background the app, then resume | dormancy |
| 7 | The `[tor] connect …` timing breakdown in logcat | the connect clock, now measuring Arti |

Nothing about it has run yet, so treat a failure at step 1 or 2 as expected-and-informative rather
than surprising.

> ⚠️ `BOOTSTRAP_PHASES` in `bootstrapTiming.ts` is fitted to **C-tor's** percentages. Arti's
> `as_frac()` follows a different curve, so the phase boundaries will need re-fitting once Arti
> reports real progress — otherwise the breakdown will confidently blame the wrong phase.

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
13. **A green `cargo check` on this crate proves less than it looks.** The cdylib exports almost
    nothing, so `--gc-sections` discards the whole graph and link-time faults never appear. Use
    `cargo test --target … --no-run` (or `--all-targets`) as the real gate — that is what caught
    `-lsqlite3`.
14. **Do not guess arti API names — read the vendored source.** It is unpacked at
    `~/.cargo/registry/src/index.crates.io-*/arti-client-0.28.0/src/{client,config,address,status}.rs`.
    Two contradictions live in there: `allow_onion_addrs` defaults to `true` in the builder while
    `StreamPrefs::connect_to_onion_services` documents it as disabled; and `HsId::from_str` **rejects
    a bare host** — it requires the `.onion` suffix STIQ does not store.
15. **`arti_client` does not re-export `HsClientDescEncSecretKey`**, only `HsId` and
    `KeystoreSelector`. Constructing the secret needs `tor-hscrypto` + `tor-llcrypto` as direct deps
    (both already in the resolved graph, so they add nothing).
16. **`default-features = false` silently drops `compression`.** Arti then negotiates
    `deflate, identity` only, costing directory bytes on every cold bootstrap — i.e. connect time,
    the thing this branch exists to reduce. Re-enabling pulls `zstd-sys`/`lzma-sys` into the
    cross-build, so it deserves its own commit and its own verification.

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
# --all-targets so the TESTS link too; a plain `check` hides link faults (trap 13).
cargo check --target aarch64-linux-android --all-targets > /tmp/a.log 2>&1; echo "EXIT=$?"
cargo build --target aarch64-linux-android --release > /tmp/a.log 2>&1; echo "EXIT=$?"
```

(minSdk is 24 — `android/build.gradle:4` — so API-21 clang is fine. `client/arti-ffi/build.sh` now
does all of the above for both ABIs and drops the `.so` into `jniLibs/`.)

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
| `client/arti-ffi/src/lib.rs` | the daemon lifecycle — real. §7.3 (C ABI export) is what is left |
| `client/arti-ffi/src/socks.rs` | **the SOCKS5 server** (new). Read its header before editing auth |
| `client/arti-ffi/src/onion_auth.rs` | base32 decode + keystore install — real |
| `client/arti-ffi/src/pt.rs` | bridges + the managed obfs4 transport — real (obfs4 only) |
| `client/arti-ffi/src/ffi.rs` | the JSON start-config contract, incl. the new `nativeLibDir` |
| `client/arti-ffi/Cargo.toml` + `Cargo.lock` | features fixed; 417-crate graph pinned. **Every feature comment there is load-bearing** |
| `client/arti-ffi/build.sh` | both-ABI `.so` recipe; documents the no-host-C-compiler workaround |
| `client/arti-ffi/build-pt.sh` | lyrebird → `libLyrebird.so` (new) |
| `client/android/.../StiqArtiModule.kt` | RN bridge — fails closed, JNI commented out |
| `client/android/.../MainApplication.kt` | **`StiqArtiPackage()` still unregistered** |

Related memory: `stiq-vs-bitchat-connect-clock.md`.
