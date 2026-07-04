# STIQ client — build notes for Claude

## Building the Android APK — READ BEFORE YOU BUILD

**Always run the dependency guard first, and never ship without it passing:**

```sh
cd client
npm run verify-deps        # MUST print "✓ … resolves the blind-RSA sub-paths" and exit 0
```

If it fails, the node_modules tree has drifted — **fix it before building** (see the trap below).
Then build the debug APK (Metro-less; the JS bundle is embedded because `bundleInDebug=true`):

```sh
cd client/android
# JAVA_HOME must point at a JDK 17 (Android Studio's JBR works):
#   export JAVA_HOME="/c/Program Files/Android/Android Studio/jbr"   (git-bash)
#   $env:JAVA_HOME="C:\Program Files\Android\Android Studio\jbr"     (PowerShell)
./gradlew assembleDebug          # or gradlew.bat on Windows
```

**APK outputs (per-ABI splits are enabled — see below):** the build now emits, under
`client/android/app/build/outputs/apk/debug/`:
- `app-arm64-v8a-debug.apk`   ← **install this on any modern phone** (a fraction of the old size)
- `app-armeabi-v7a-debug.apk` ← only for old 32-bit ARM devices
- `app-universal-debug.apk`   ← all ABIs in one (the old `app-debug.apk`); for CI / unknown targets

```sh
# Install the slim arm64 APK on a physical phone (use -d if plain -r errors, per the handoffs):
adb install -r app/build/outputs/apk/debug/app-arm64-v8a-debug.apk
```

Key gradle flags in `gradle.properties`: `bundleInDebug=true`, `hermesEnabled=true`,
`newArchEnabled=false`. **ABIs** are now `armeabi-v7a,arm64-v8a` only — the emulator-only `x86`/`x86_64`
slices were dropped (they roughly doubled the ~290 MB fat APK for code no real phone runs). An x86_64
emulator dev overrides per-build: `./gradlew assembleDebug -PreactNativeArchitectures=x86_64`. Per-ABI
splits (`app/build.gradle → splits.abi`) then emit one slim APK per ABI so a device ships only its own
`.so`. SDK path is in `android/local.properties`.

For a real distribution build, produce a minified **release** (`assembleRelease`: R8 + `shrinkResources`
+ non-debuggable in-place native libs) with a real signing key — see `LAUNCH_PERF_AUDIT_2026-07-04.md`
(P6). The release variant has not yet been smoke-tested; keep `assembleDebug` for field builds until it is.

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
