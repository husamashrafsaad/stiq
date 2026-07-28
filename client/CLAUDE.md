# STIQ client — build notes for Claude

## Building the Android APK — READ BEFORE YOU BUILD

**Always run the dependency guard first, and never ship without it passing:**

```sh
cd client
npm run verify-deps        # MUST print "✓ … resolves the blind-RSA sub-paths" and exit 0
```

If it fails, the node_modules tree has drifted — **fix it before building** (see the trap below).

**The app builds as TWO product flavors** (`tor` dimension, app/build.gradle): `arti` (Rust
arti-client engine, the default distribution) and `ctor` (classic C-tor via
`info.guardianproject:tor-android` + IPtProxy). Same features, same JS bundle, same
applicationId + signing — only the embedded Tor engine differs; `versionName` carries the
`-arti`/`-ctor` suffix. Engine-specific Kotlin lives in `src/arti/` / `src/ctor/` source sets
(NEVER in `src/main/` — the other flavor must not compile against it); the JS side selects the
engine at runtime by probing which native module is linked (`createTorBackend()`, src/tor).

**Field/distribution builds are `assembleArtiRelease` / `assembleCtorRelease`** (plain
`assembleRelease` builds both; since 2026-07-23 — smoke-tested on device:
launch, Tor connect, relay traffic, interactive UI). Debug-variant APKs carry
`android:debuggable=true`, which forces ART into debug mode and slows the ENTIRE native layer
(SQLCipher, Tor service, the RN bridge, rendering) on every phone that installs one — this was a
root cause of the fleet-wide "glitchy and heavy" reports on non-flagship devices. Release is R8-
minified + `shrinkResources` (64 MB vs 95 MB arm64) and is deliberately signed with the SAME debug
keystore (see `build.gradle`), so it installs cleanly over any previously distributed APK.

```sh
cd client/android
# JAVA_HOME must point at a JDK 17 (Android Studio's JBR works):
#   export JAVA_HOME="/c/Program Files/Android/Android Studio/jbr"   (git-bash)
#   $env:JAVA_HOME="C:\Users\...paths with spaces...\jbr" → use PowerShell on Windows; running
#   gradlew.bat via git-bash's `cmd //c` mangles paths (MSYS) and fails with "not recognized".
./gradlew assembleArtiRelease    # FIELD build (arti engine). assembleCtorRelease = C-tor twin.
                                 # assembleArtiDebug etc. = Metro-less dev/test builds only.
```

**Bump `versionCode` AND `versionName` (app/build.gradle) on every fleet-distributed build** —
versionCode gates upgrades and the in-app update repo; versionName is the only version a user can
read back from App info. Every pre-2026-07-23 APK said 1.0/1, which is how the fleet silently
drifted onto stale builds.

**APK outputs (per-ABI splits are enabled — see below):** under
`client/android/app/build/outputs/apk/arti/release/` (ctor flavor under `.../apk/ctor/release/`
with `ctor` in the names; debug variants under `.../<flavor>/debug/`):
- `app-arti-arm64-v8a-release.apk`   ← **distribute this to any modern phone**
- `app-arti-armeabi-v7a-release.apk` ← only for old 32-bit ARM devices
- `app-arti-universal-release.apk`   ← all ABIs in one; for CI / unknown targets

```sh
# Install the slim arm64 APK on a physical phone (use -d if plain -r errors, per the handoffs):
adb install -r app/build/outputs/apk/arti/release/app-arti-arm64-v8a-release.apk
```

Key gradle flags in `gradle.properties`: `bundleInDebug=true`, `hermesEnabled=true`,
`newArchEnabled=false`. **ABIs** are now `armeabi-v7a,arm64-v8a` only — the emulator-only `x86`/`x86_64`
slices were dropped (they roughly doubled the ~290 MB fat APK for code no real phone runs). An x86_64
emulator dev overrides per-build: `./gradlew assembleDebug -PreactNativeArchitectures=x86_64`. Per-ABI
splits (`app/build.gradle → splits.abi`) then emit one slim APK per ABI so a device ships only its own
`.so`. SDK path is in `android/local.properties`.

R8 keeps for reflection/JNI entry points live in `app/proguard-rules.pro` — a NEW native module,
worker, or JNI-loaded class may need a keep there or release will crash where debug works (the
`com.stiq.client.**Module`/`**Package` rules already cover conventionally-named RN modules). Before
any PUBLIC (Play) distribution, swap the debug-keystore signing for a real upload key — see
`LAUNCH_PERF_AUDIT_2026-07-04.md` (P6).

## THE @noble/hashes trap (this WILL silently break onboarding if ignored)

`onboarding/webcryptoShim.ts` (the pure-JS blind-RSA backing for credential enrollment) imports
`@noble/hashes/sha1`, `/sha256`, `/sha512`. Those sub-paths exist in **@noble/hashes v1.x**.

`nostr-tools` and its deps (`@noble/curves`, `@scure/bip32`, `@scure/bip39`) require **@noble/hashes
v2**, which RELOCATED them (sha256/sha512 → `/sha2`, sha1 → `/legacy`). The lockfile pins the
correct tree — **v1.8.0 at the top** (where the shim resolves) and **v2 nested** under the
transitive consumers. That tree is what builds a working app.

A plain **`npm install`** or **`npm dedupe`** can HOIST v2 to the top, overriding the pinned v1.8.0.
When that happens, tsc/jest/Metro can't resolve `@noble/hashes/sha256`, and **onboarding's blind-RSA
dies at runtime in Hermes** — an APK that "builds" but can't enroll anyone.

**Rules:**
- Prefer **`npm ci`** (reproduces the lockfile exactly). Avoid a bare `npm install` unless you then
  re-run `npm run verify-deps`.
- If drift happens, fix it (either works):
  ```sh
  npm ci --legacy-peer-deps
  npm install @noble/hashes@1.8.0 --legacy-peer-deps   # surgical
  ```
- `npm run verify-deps` is the hard gate; `postinstall` runs it in `--warn` mode so any install that
  causes drift prints the problem immediately.

## Verifying a change
`npm run typecheck` (tsc), `npm test` (jest), `npm run lint`. All three should be clean before a
build/commit. Worktrees lack `client/node_modules` — junction the main checkout's in to run them.
