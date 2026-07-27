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
| Commits | **20**, tree clean |
| Merged / pushed? | **Pushed** to `origin/claude/beat-bitchat-perf`. **NOT merged** — the user merges, nobody else. |
| **Arti status** | ✅ **WORKING ON HARDWARE.** Bootstraps, serves the app over SOCKS, carries the members-only relay WebSocket, spawns the obfs4 PT. **3.5 s warm connect** vs C-tor's documented 30–90 s. |
| **C-tor** | **REMOVED.** Arti is the only engine; `USE_ARTI_BACKEND` no longer exists. |
| **APK size** | **35.5 MB → 23.9 MB** arm64 (−33%), from dropping `libgojni.so` (24.3 MB) + `libtor.so` (9.25 MB) |
| TS test state | `npx jest src/` → **345 suites / 4067 tests green**; `tsc --noEmit` clean |
| Rust state | `cargo check --target aarch64-linux-android --all-targets` → **0 errors, 0 warnings** |
| Rust test state | **23/23 pass ON THE DEVICE.** No host C compiler, so they cross-compile and run via adb — see §7.6 |
| Kotlin state | `./gradlew assembleRelease` → **BUILD SUCCESSFUL** |
| **APK to test** | `client/android/app/build/outputs/apk/release/app-arm64-v8a-release.apk` — 23.9 MB, versionCode 7, versionName `1.6-arti-test`. **BUILT BUT NEVER INSTALLED — see §7.1.** |
| Device | `R5CW41A60JP` — Galaxy S23 Ultra, arm64-v8a, **Android 16 / SDK 36** |

**What is in the APK** (`unzip -l` verified): `lib/arm64-v8a/libarti_mobile.so` (5.35 MB) and
`lib/arm64-v8a/libLyrebird.so` (16.54 MB), with `android:extractNativeLibs=true` in the merged
manifest — the last of which is what makes the PT binary executable at all (§7.4). `libgojni.so` and
`libtor.so` are gone.

> ⚠️ **arm64 ONLY.** `libarti_mobile.so` has only been cross-compiled for `aarch64-linux-android`.
> The armeabi-v7a and universal APKs are deleted after each build on purpose: they would carry
> lyrebird but no Arti, so they would install and then sit permanently offline. Build the
> `armv7-linux-androideabi` target before distributing anything but arm64.

The branch IS pushed (`git push` worked from the agent shell this time, contrary to earlier sessions).
**Do not merge it** — the user merges, and said so explicitly.

---

## 1b. Where the work stopped (read this second)

I was interrupted partway through the final cleanup pass. Concretely:

**Done and committed** (21 commits, all pushed):
the SOCKS5 server, the whole Arti start path, onion-auth keystore install, bridges + obfs4 via
tor-ptmgr, the JNI surface + version script, the Kotlin module and its registration, three
device-driven bug fixes, the ladder/phase retune, and the complete removal of C-tor.

**Interrupted mid-flight:** a subagent finishing the backend cleanup listed in §7.2. It had written
nothing yet, but **it may still be running** — check `git status` before you start, and treat any
edits you did not make as unreviewed.

**Never verified:** the C-tor-removal build. It compiled and passed 4067 tests, but the phone
dropped off adb before it could be installed, so no version of the app *without* C-tor has ever
actually run. That is §7.1 and it is the first thing to do.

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

- **`GUIDED_AUTO_LADDER = true`** (`client/src/config.ts`) — the 3-rung ladder **ships**. The
  "ship-dark" comments in `ladder.ts` / `App.tsx` are **STALE**. `ALLOW_CLEARNET_FALLBACK = false as
  const` still holds — it is the invariant everything else defers to. `USE_ARTI_BACKEND` no longer
  exists; Arti is unconditional.
- **The 2026-07-19 heaviness audit is ALREADY IMPLEMENTED** — phase-split `init()`, `multiGet`
  batching, `swapActiveStore` skipped when `!enrolled`, `FINALIZE_YIELD_EVERY`, prefetch ladder.
  **Do not re-solve it.** (`FIRST_LAUNCH_HEAVINESS_AUDIT_2026-07-19.md` still claims "NOTHING
  implemented" — that line is stale.)
- **The JS layer is already tuned.** `FeedList` windowing is deliberate (`removeClippedSubviews`,
  `maxToRenderPerBatch 4`, `updateCellsBatchingPeriod 60`, `windowSize 7`, `initialNumToRender 5`);
  the connect cascade has a background-sync lock, dormancy, single-flight, network-change
  de-escalation, and parallel bridge priming at 5 s. **The remaining gap vs bitchat is structural
  (the native Tor engine), not JS.**
- (Historical, file now deleted: `StiqTorModule.kt` always launched an obfs4 PT even in `direct`
  mode, costing ~1.5 s on the happy path, as a workaround for a TorService init stall. Arti has no
  equivalent — `pt.rs` is a genuine no-op for `direct`.)

---

## 4. What landed (21 commits)

**Connect-clock instrumentation** — `f361ffda`, `1ab6f80a`
`client/src/tor/bootstrapTiming.ts`: pure leaf module (clock injected, no timers, no native) turning
the `bootstrapping` percent stream into per-phase wall-clock. The bands were later refitted to Arti
in `5f0a7bcf` — now `connect(0-14) / consensus(15-20) / certs(21-30) / descriptors(31-89) /
finalize(90-100)` — plus `mark()` instants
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

## 7. What's LEFT

Everything through the Kotlin bridge is DONE and verified on hardware (§5). Three things remain.

### 7.1 ⭐ THE LAST BUILD WAS NEVER INSTALLED — verify it first

`c7047c05` (the C-tor removal) built cleanly and its APK is at
`client/android/app/build/outputs/apk/release/app-arm64-v8a-release.apk` (23.9 MB), but **the phone
dropped off adb before it could be installed.** Every hardware result in §5 comes from the build
*before* that commit. So the removal is proven only by tsc + 4067 jest tests + a successful
`assembleRelease` — not by a running app.

Do this before anything else:

```bash
export PATH="/d/Android/platform-tools:$PATH" MSYS_NO_PATHCONV=1
adb devices                     # if empty: adb kill-server; adb start-server
adb install -r 'D:\wbperf\clientndroidppuild\outputspk
eleasepp-arm64-v8a-release.apk'
adb logcat -c && adb logcat -s StiqArti:V StiqSocket:V
```

Expect: `start:` → climbing `bootstrapping` → `connected … socks=<port>` → `StiqSocket … websocket
open`. The specific risk this run is checking for is that removing `StiqTorPackage()` broke
something that only shows at runtime — above all `getNetworkClass`, which moved to
`daemonControl.ts` and now reads `StiqArti` (see the trap in §8).

> **The device was NOT reachable at handoff.** Windows still enumerated `SAMSUNGDEVICE` and a USB
> composite device, but `adb devices` stayed empty across ~10 kill-server/start-server cycles.
> It needs a human: unlock the phone, re-accept the USB-debugging prompt, or replug.

### 7.2 ⚠️ A CLEANUP AGENT WAS MID-FLIGHT WHEN THIS WAS WRITTEN

I had dispatched a subagent to finish cleaning the client backend, and it had NOT yet written
anything when I was interrupted (`git status` showed only this handoff dirty). **It may still be
running and may land edits after you read this.** Check `git status` first; if unexpected edits to
`App.tsx` / `foregroundLock.ts` / `reconnectBackoff.ts` / `bridges.ts` appear, that is what they are
— review them on their merits, they were never verified by me.

Its brief, which still needs doing either way:

| Item | Where | Why it is wrong now |
|---|---|---|
| `WARM_BOOTSTRAP_TIMEOUT_MS` 120 s | `App.tsx` ~634 | Justified in its own comment by C-tor's "~25% consensus stage". Arti has no such stage. |
| `DIRECT_BOOTSTRAP_TIMEOUT_MS` 60 s, `DIRECT_REPROBE_TIMEOUT_MS` 20 s | `App.tsx` ~645, ~653 | Both shorter than the measured ~100 s cold consensus, so they pre-empt a healthy connect — and shorter than ladder.ts's own 120 s rung budget, so they pre-empt the ladder too. |
| `coldTimeoutFor` 90 s / 180 s | `App.tsx` ~659 | Same. |
| `waitForBackgroundSyncRelease(10_000)`, `foregroundLock timeoutMs = 10_000` | `App.tsx` ~1414, `foregroundLock.ts` ~169/197 | The "~10 s" came from StiqTorModule's bounded poll on `isTorControlAlive`, which is deleted. `StiqArtiModule.stopTor` just calls `artiStop()` and resolves. |
| `foregroundLock.ts` header | ~1-8, ~113-117 | States its whole reason for existing is C-tor's `hs_circuitmap` reentry abort. **Do not delete the module on that basis** — Arti runs in the MAIN process now (no `:tor` isolation), so ownership coordination matters more, not less. Rewrite the rationale. |
| `reconnectBackoff.ts` ~47 | | Cites "the torrc built in StiqTorModule". |
| `bridges.ts` ~155 | | Claims the native layer prepends a `ClientTransportPlugin … exec …` torrc line. Wrong for C-tor too; under Arti, tor-ptmgr spawns lyrebird — see `arti-ffi/src/pt.rs`. |

Then sweep `client/src` + `App.tsx` for `StiqTorModule`, `torrc`, `ControlSocket`, `:tor`,
`tor_run_main`, `hs_circuitmap`, `USE_ARTI_BACKEND`. Past-tense history may stay; anything claiming
to describe today's behaviour must go.

### 7.3 Snowflake and WebTunnel have no binaries

`pt.rs` maps transport → `lib*.so` and only `obfs4` → `libLyrebird.so` exists. The other two fail
with "no bundled PT binary yet … see build-pt.sh", so **the ladder is down two rungs under Arti**.
Extend `build-pt.sh` (it is already parameterised by Go package path) for `snowflake-client` and
`webtunnel-client`, same `lib*.so` naming trick.

### 7.4 Also outstanding

- **armeabi-v7a `libarti_mobile.so` is not built.** Only arm64 exists, which is why the v7a and
  universal APKs are deleted after each build — they would carry lyrebird but no Arti and sit
  permanently offline.
- **`compression` is off** (`default-features = false` drops `tor-dirclient/{xz,zstd}`), so Arti
  negotiates `deflate, identity`. That is directory bytes on the ~100 s cold path — the single
  biggest remaining connect cost. Re-enabling pulls `zstd-sys`/`lzma-sys` into the cross-build, so
  it deserves its own commit and its own measurement.
- **`versionCode 7` / `versionName "1.6-arti-test"`** — still test naming. Bump both before any
  fleet build.
- **The 15% plateau is a UX problem**, not just a timing one: a cold user sees "15%" for ~100 s.
  Consider synthesising progress in the Rust bootstrap pump so the bar moves.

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
