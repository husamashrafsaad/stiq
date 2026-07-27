# React Native New-Architecture Migration — Sequencing Plan

**Status: planning only.** No migration work was performed. This document verifies the audit's
Tier-1.2 finding against the real repo state and today's RN/library ecosystem, inventories every
native module that would need to move, and lays out phases that each leave the app shippable. It
is meant to be picked up and executed later — read `## Phase 0` first when that day comes, it has
shrunk since the audit was written.

Author's note on scope: this plan touches files owned by other agents in the shared worktree
(`android/**`, `App.tsx`, native modules) only by *reading* them for inventory purposes. Nothing
outside this document was edited.

---

## TL;DR for someone who wants the smoothness win without the migration

**There is no shortcut that gets `startTransition` working without new-arch.** That specific win
is gated behind Fabric — see "Verifying the startTransition claim" below. It is a hard gate, not a
config flag.

There IS a shortcut for two of the three things motivating this: **Reanimated is already on 3.16.7
and already new-arch-independent for everything the app currently uses it for** (shared values,
worklets, layout animations) — nothing in the smoothness backlog needs Reanimated 4 specifically
unless a future feature wants its CSS-animation-driver features. And **FlashList v1 already runs
fine on the old architecture today** — if any feed screen is janky right now, swapping `FlatList` →
`@shopify/flash-list` v1 (`^1.x`, NOT v2) is a same-day, no-new-arch-required change and is the
single cheapest step that delivers a user-visible smoothness win on the list-heavy screens
(feed, channels, groups) — recommended as an independent, immediate action regardless of when the
new-arch migration happens. See Phase 0.5.

Everything else in this document is the sequencing for the real migration, needed for
`startTransition` and FlashList v2/Reanimated 4 specifically.

---

## 1. Verifying the audit's version claims against this repo

Checked directly in `D:\w\bbperf\client`:

| Claim | Audit said | Actually is | Verdict |
|---|---|---|---|
| RN version | (implied current, pre-migration) | **0.76.5** (`package.json`) | confirmed |
| React version | not mentioned | **18.3.1** | **gap in audit** — see below |
| New arch flag | `newArchEnabled=false` is inert on 0.82+ | `android/gradle.properties`: `newArchEnabled=false`, `hermesEnabled=true` — currently a live, respected flag on 0.76 | confirmed |
| Kotlin | 1.9.24 pinned | **1.9.24** (`android/build.gradle` `kotlinVersion`) | confirmed |
| targetSdk | guard blocks ≥35 | **34**, `compileSdk`=35, `buildToolsVersion`=35.0.0, `ndkVersion`=26.1.10909125 — the `TOR-NATIVE-1` `GradleException` guard in `android/build.gradle` throws if `targetSdkVersion >= 35` | confirmed, and the guard text itself is accurate and well-reasoned |
| Gradle | not mentioned | **8.10.2** (`gradle-wrapper.properties`) | **gap in audit** — see below |
| `Service.onTimeout` prerequisite | "another agent is implementing exactly that right now" | **Already implemented** in `StiqSyncService.kt` — both `onTimeout(startId)` (API 34 shortService) and `onTimeout(startId, fgsType)` (API 35 typed) are overridden, wired to `StiqFgsBudget`, a wake-lock hold, and a JS-side abort event (`STIQ_SYNC_TIMEOUT_EVENT`) that lets the in-flight Arti/Tor shutdown unwind through its normal `finally` rather than being killed mid-teardown | **audit understated progress — this is functionally done, not "landing"; needs a real-device soak test under `targetSdk=35` before being trusted, not a rewrite** |
| unifiedpush pin | "moves together" with Kotlin | `implementation("org.unifiedpush.android:connector:3.0.10")` in `android/app/build.gradle`, with an in-repo comment explaining 3.1.2+ needs Kotlin metadata 2.1.0+, unreadable by the 1.9.24 compiler | confirmed, and the repo's own comment already documents the exact trigger |
| secp256k1-kmp pin | "moves together" with Kotlin | `implementation("fr.acinq.secp256k1:secp256k1-kmp-jni-android:0.15.0")`, same Kotlin-metadata reasoning, also commented in-repo | confirmed |
| RN 0.82 deletes old arch | claimed | **Confirmed via reactnative.dev's own 0.82 release post**: `newArchEnabled=false` / `RCT_NEW_ARCH_ENABLED=0` are *ignored* starting 0.82; 0.81 is "the last version with a working opt-out flag" | confirmed |
| RN 0.82 forces targetSdk 36 | claimed | Confirmed — the 0.82 template's `android/build.gradle` ships `compileSdkVersion=36`, `targetSdkVersion=36`, `buildToolsVersion=36.0.0`, `ndkVersion=27.1.12297006` | confirmed |
| RN 0.82 forces Kotlin 2.1.20 | claimed | Confirmed — 0.82 template pins `kotlinVersion=2.1.20` | confirmed |
| @notifee archived April 2026 | claimed | Confirmed — Invertase archived the repo 2026-04-07; last release **v9.1.8**, which is exactly the version this repo already pins (`package.json`: `"@notifee/react-native": "^9.1.8"`) | confirmed, and this repo is already on the final upstream release, so there is no "wait, a patch might land" option |

### Two things the audit missed

1. **React version bump comes bundled in.** RN 0.82 ships React **19.1.1**; this repo is on React
   **18.3.1**. A React 18→19 bump is its own migration (removed `defaultProps` on function
   components, `ref` as a plain prop, changed `act()` behavior in tests, etc.) and needs its own
   read of `client/src/**` for React-18-only patterns before Phase 3 below. Not investigated
   further here — flagged as in-scope work the audit didn't size.

2. **Gradle 8→9 is forced, not just AGP/Kotlin.** RN 0.82's template moved `gradle-wrapper.properties`
   from Gradle 8.x to **Gradle 9.0.0**. This repo is on 8.10.2. Gradle major bumps have their own
   deprecation-removal history (this project's own Gradle 8.10.2 already had to route around
   AGP/Gradle version-compat constraints once — see `android/build.gradle` history) — budget a
   half-day for this alone during Phase 3, separate from the RN bump itself.

### Verifying the `startTransition` claim specifically

This was checked rather than trusted, because it's the load-bearing technical claim for why the
user should care. Two separate things are true and the audit's phrasing conflates them slightly:

- **General React semantic (true on web too, not RN-specific):** an update triggered by a
  `useSyncExternalStore`-backed store is *always* synchronous by React's own design, even inside
  `startTransition` — this is documented React behavior, not a bug.
- **RN-specific and the actual point:** independent of the store question, React's concurrent
  features (`startTransition`, `useTransition`, `Suspense` for data, selective hydration) require
  the ability to interrupt and resume a commit, which the old bridge/Paper renderer cannot do —
  its commit phase is unconditionally synchronous. Fabric's commit phase can run synchronously
  *or* concurrently, which is described in React Native's own architecture docs as "what makes
  Concurrent React work on React Native for the first time." React Native's new-architecture
  working group has stated directly that concurrent features working under the legacy interop
  layer would be **accidental**, not supported.

  Net: the audit's conclusion — `startTransition` is inert app-wide today — is **correct**. The
  precise mechanism is "Paper's commit is hard-wired synchronous," which is a fair paraphrase of
  what the audit called "returns SyncLane for every update."

---

## 2. Native module inventory — the actual deliverable

Every module registered in `MainApplication.kt`, checked by reading its class declaration:

| Module | Type today | New-arch path |
|---|---|---|
| `StiqArtiPackage` (Tor/Arti JNI, `StiqArtiModule`) | legacy `ReactPackage` / `ReactContextBaseJavaModule`, JNI-backed | **Custom — must be ported or interop-verified.** Highest-risk module in the app (see §3). Owned by the arti-ffi track; this migration must not touch its JNI surface, only its RN registration wrapper. |
| `StiqSocketPackage`, `StiqHttpPackage`, `StiqWebProxyPackage` | legacy `ReactPackage` | Custom, no JNI — should ride the Legacy Interop Layer with no code change; verify no synchronous cross-bridge calls RN's interop can't proxy. |
| `StiqKeystorePackage`, `StiqBiometricPackage`, `StiqScreenGuardPackage` | legacy `ReactPackage` | Custom, thin wrappers over Android framework APIs — low risk, interop layer candidate. |
| `StiqKdfPackage`, `StiqSchnorrPackage`, `StiqRsaMathPackage`, `StiqPowPackage`, `StiqPowerPackage` | legacy `ReactPackage`, native math (secp256k1-kmp / hand-rolled) | Custom — interop layer candidate; `StiqSchnorrPackage`/`StiqRsaMathPackage` carry the Kotlin-pin coupling from §1, so they can't move independently of the Kotlin bump. |
| `StiqImagePackage`, `StiqAudioPackage`, `StiqFilesPackage` | legacy `ReactPackage` | Custom — interop layer candidate; audio module is flagged elsewhere in project memory as having WIP uncommitted work, so coordinate before touching. |
| `StiqUnifiedPushPackage` (+ `StiqUnifiedPushReceiver`) | legacy `ReactPackage`, wraps `org.unifiedpush.android:connector` | The connector itself is a plain Android library, not an RN component — arch-agnostic. Only the thin `ReactPackage` wrapper needs interop verification. |
| `StiqWorkManagerPackage`, `StiqUpdatePackage` | legacy `ReactPackage` | Custom — interop layer candidate. |
| `NoCabPackage` / `NoCabViewManager` / `NoCabView` | legacy `ReactPackage` **+ `ReactViewManager`** (a Fabric-relevant **ViewManager**, not just a NativeModule) | **Different risk class from the rest.** ViewManagers need the *Fabric* interop layer, not the TurboModule interop layer — measure/manual-layout APIs are the parts that historically don't proxy cleanly. `NoCabViewManager` extends the *generic* `ReactViewManager` (styled like a plain `<View>`, per its own doc comment) rather than doing custom native drawing, which is the best case for Fabric interop — but it is the one module in this app that must be hands-on tested, not assumed. |
| `@op-engineering/op-sqlite` (SQLCipher) | **JSI-based**, not a bridge NativeModule | Arch-agnostic by construction — JSI works identically under Paper and Fabric. Lowest risk in the whole inventory *if* the installed version still builds against RN 0.8x's JSI headers; version-bump it alongside RN itself and re-run `npm run verify-deps`. |
| `secp256k1-kmp-jni-android` | plain JNI Android library (not an RN module at all) | Arch-agnostic; only the Kotlin-metadata pin (§1) matters, not new-arch. |
| `react-native-reanimated` 3.16.7 | supports both archs today | New-arch-only starting **v4** (confirmed: SWMansion's own compatibility table and a live GitHub issue titled "Crash on first start (Reanimated 4 supports only the React Native New Architecture)"). Staying on 3.x is fine through the whole migration; only bump to 4 *after* new-arch is verified stable, and only if a feature actually needs v4's CSS-driver API. |
| `react-native-webview`, `react-native-svg`, `react-native-image-picker`, `@react-native-async-storage/async-storage`, `@react-native-clipboard/clipboard` | third-party, actively maintained | Not individually verified line-by-line here (out of scope for a planning pass) — **action item for whoever executes Phase 1**: check each on reactnative.directory's New Architecture filter and re-confirm on the actual installed version, since directory listings can lag. General ecosystem confidence is high for all five (all are top-tier maintained packages that added Fabric support 2023-2024), but "high confidence" is not "verified." |
| `react-native-camera-kit` | third-party | **Not a risk.** Earlier drafts of this table cited teslamotors/react-native-camera-kit#512 (`CKCamera` "Unimplemented component" on Fabric) as a "still-open" blocker. It isn't: that issue was **closed 2025-02-11** with the maintainer's own comment "new architecture is now merged #672 ... Agreed. Closing," New Architecture support shipped in **v14.1.0** (Nov 2024) and was further revamped in **v16.0.0** (Sep 2025). This app's installed pin is **`^18.0.0`** (May 2026) — roughly 1.5 years and four major versions past the fix. Net: camera-kit should be treated the same as the other actively-maintained third-party rows above (webview/svg/image-picker/etc.) — general confidence high, re-confirm the exact installed version against reactnative.directory during Phase 1, but there is no known outstanding Fabric defect to budget around, and no basis here for pre-emptively swapping to `react-native-vision-camera`. |
| `@notifee/react-native` | legacy bridge | Separate track — see §5. Not blocking the RN migration (notifee still *runs* under the interop layer even archived), but should move first regardless. |

**Bottom line on the "single unported custom native blocks the whole migration" risk named in the
task:** this app has **~20 custom `ReactPackage` modules**, none of which use codegen/TurboModule
specs today. That sounds alarming but is the *normal* starting state for any RN app this age — RN's
Legacy Interop Layer (shipped 0.74+, and still present through 0.81) is built to run exactly this
shape of code unmodified. The actual blocking risk is **not** "20 modules to rewrite" — it is:
(a) the one Fabric ViewManager (`NoCabViewManager`), because View interop is less mechanical than
NativeModule interop, and (b) `StiqArtiModule`, because it is the one module where "probably fine
under interop" is not good enough given what a silent behavior change would cost (see §3). Everything
else can very plausibly ride the interop layer with zero rewrite through Phase 2, and only wants a
real TurboModule conversion, if ever, as later cleanup once 0.82+ removes the interop layer's need
(interop is itself deprecated-by-design, not a permanent crutch — budget for eventual full
TurboModule conversion of all ~20 modules as a *post-migration* task, not a Phase 1-3 blocker).

---

## 3. Phased plan

Every phase below ends in a state that builds, installs, and has a defined verification step. No
phase leaves the app in a broken intermediate state on `master`.

### Phase 0 — Independent, do-anytime prerequisites (no RN version change)
- Confirm `Service.onTimeout` (already implemented — §1) survives a real soak test: force the
  6h/24h dataSync budget in a debug build (Android has a debug ADB command to shrink the FGS
  timeout for testing) and confirm the JS abort path actually reaches `TorManager.disconnect()` →
  `StiqArti.stopTor()` cleanly, with no `state.lock` left behind on the next cold start. This is
  the actual prerequisite the audit was pointing at, and it should be closed out **before** Phase 3
  raises targetSdk, not treated as done just because the code exists.
- Inventory freeze: pin exact current-working versions of all ~20 custom modules' Kotlin sources
  (already effectively pinned by being in-repo) so Phase 2/3 diffs are legible.
- **Verifiable at end of phase:** a device log showing a forced FGS timeout, the abort event firing,
  and a subsequent successful Tor cold-start with no lock contention.

### Phase 0.5 — Ship the smoothness win now, independent of everything else
- Swap `FlatList` → `@shopify/flash-list` **v1** (last v1.x release, NOT v2) on the feed-heavy
  screens (feed, channels, groups, DMs list) as its own small PR. v1 runs on the old architecture
  unmodified.
- **Verifiable at end of phase:** scroll FPS/jank comparison before/after on the S23 Ultra device
  already on `adb`, on the longest real list in the app (the main feed).
- This phase does not block or get blocked by anything else in this document — recommended as an
  immediate, separate action regardless of the new-arch timeline.

### Phase 1 — RN 0.76 → 0.81, new arch flag OFF (mechanical upgrade only)
- Walk `react-native-upgrade-helper` diffs version-by-version (0.77 → 0.78 → 0.79 → 0.80 → 0.81) —
  do not attempt to skip straight from 0.76 to 0.81; each intermediate version's codegen/Gradle
  plugin changes are what the helper diffs against, and skipping steps is how upgrade attempts
  silently drop a file the helper would have flagged.
- Keep `newArchEnabled=false` the entire time. This phase is pure dependency/build-tooling churn:
  RN version, `@react-native/*` packages, RN Gradle plugin, Metro config shape.
- Re-run `npm run verify-deps` after every step (the `@noble/hashes` v1/v2 hoist trap in
  `client/CLAUDE.md` is exactly the kind of drift a multi-version dependency bump reintroduces).
- **Verifiable at end of phase:** `assembleRelease` succeeds, `npm run typecheck && npm test` clean
  (narrow globs per the worktree rules, not the full suite), and a manual smoke pass on-device:
  Tor connect, feed load, post, DM send — the same smoke list used for every release build per
  `client/CLAUDE.md`.

### Phase 2 — Flip `newArchEnabled=true` on RN 0.81 (still not 0.82)
- This is the phase that actually exercises the Legacy Interop Layer against all ~20 modules plus
  `NoCabViewManager`. 0.81 is deliberately still on the pre-0.82 line because it's the last version
  where new-arch is a *reversible* flag — if something in the inventory doesn't survive interop,
  flip back to `false` and fix forward without being stuck on a version with no escape hatch.
- Module-by-module verification order, riskiest first (fail fast on the modules that matter most):
  1. `StiqArtiModule` — full Tor lifecycle: cold start, background/foreground transitions, the
     Phase 0 FGS-timeout path again (interop can change how Android schedules the service's JS
     thread — re-verify, don't assume Phase 0's result still holds).
  2. `NoCabViewManager` — the floating copy/paste bubble's actual visual behavior under Fabric
     (measure/positioning is the classic Fabric-interop failure mode for ViewManagers).
  3. `StiqSchnorrModule` / `StiqRsaMathModule` — verify blind-RSA and schnorr-verify still round-trip
     (these gate onboarding and event ingest; a silent no-op here is the "builds but can't enroll
     anyone" failure mode already documented for the `@noble/hashes` trap).
  4. Remaining ~15 modules — batch smoke test (each surface that exercises them: audio note, image
     upload, biometric unlock, push receive, background sync, screen-guard, file export/import).
- **Verifiable at end of phase:** the same on-device smoke list as Phase 1, plus explicit pass/fail
  per module above, run on the physical S23 Ultra (emulator new-arch behavior has historically
  diverged from device behavior for exactly this kind of interop edge case).

### Phase 3 — RN 0.82+ (old architecture physically removed)
- Only attempted after Phase 2 has run clean for a real stretch (the audit's implied caution here
  is sound: this is the one-way door).
- Bundled in this phase, not before: React 18→19 bump (own migration, not sized here — read
  `client/src/**` for React-18-only patterns first), Gradle 8→9, Kotlin 1.9.24→2.1.20 (unlocks
  the unifiedpush/secp256k1-kmp pins in the same PR — do not bump Kotlin without also bumping
  those two, or the build breaks on the Kotlin-metadata mismatch documented in-repo), targetSdk
  34→36 (only after Phase 0's FGS soak test is trusted — do this in two steps, 34→35 then 35→36,
  since the `TOR-NATIVE-1` guard's entire concern is keyed to the 35 boundary specifically, not 36).
- Remove the `TOR-NATIVE-1` `GradleException` guard in `android/build.gradle` as the literal last
  step of this phase, not before — that guard is doing its job correctly today and should keep
  doing it until every prerequisite it names is actually closed.
- **Verifiable at end of phase:** full release smoke pass + a repeat of the Phase 0 FGS soak test
  at the real targetSdk (not simulated), + `assembleRelease` producing a working arm64 APK installed
  over the previous version without a fresh-install wipe (the app's own upgrade-continuity bar per
  existing release practice).

### Post-migration (not blocking, do opportunistically)
- Convert the ~20 legacy `ReactPackage` modules to real TurboModules/codegen specs, retiring
  reliance on the interop layer.
- Bump Reanimated 3→4 if/when a feature needs the CSS-driver API.
- Bump FlashList v1→v2 (only possible now — v2 is new-arch only) if Phase 0.5's v1 swap wasn't
  enough on some screen.
- Re-enable `startTransition` where it will actually help (feed sort switches, search-as-you-type,
  tab switches under load) — this is the payoff, but it is app code work, not infra work, and
  should be scoped separately once the infra lands.

---

## 4. Risks, called out honestly

**Tor/Arti-specific — the one this session already paid for once.** This session independently
lost hours to a state-lock leak (`state/state.lock`) caused purely by task/runtime lifetime — a
dropped `TorClient` not aborting arti's tokio tasks. A bridgeless-migration changes exactly the kind
of thing that caused that: native module lifetime and threading under RN's runtime. Concretely,
watch for:
- Whether the interop layer (Phase 2) or bridgeless mode (Phase 3, since new-arch is commonly run
  bridgeless) changes *when* `StiqArtiModule`'s Kotlin object is garbage-collected relative to when
  JS believes it has called `stopTor()` — a GC timing change here reproduces the exact bug class
  already diagnosed, from an entirely different trigger.
- The `StiqSyncService` teardown chain documented in its own source (§1) explicitly depends on
  `HeadlessJsTaskService.onDestroy()` **not** tearing down the React context — if new-arch/bridgeless
  changes that lifecycle guarantee (it changes *how* the JS runtime is hosted), this carefully-built
  clean-unwind path silently stops working with no build-time signal. This is the single most
  important thing to explicitly test in Phase 2 step 1, not infer from "the build succeeded."
- Any move to bridgeless React Native changes thread affinity assumptions for JNI callbacks —
  confirm `StiqArtiModule`'s async callback path (however it signals Tor bootstrap progress back to
  JS) still lands on the expected thread; a wrong-thread JNI callback is a crash class new-arch
  migrations commonly surface late, on-device only, not in CI.
- Do this phase's testing physically on-device, not the emulator — this project has an existing,
  documented pattern of Tor/threading bugs that only reproduce on real hardware.

**Non-Tor risks:**
- `NoCabViewManager`'s Fabric interop is the least-precedented item in the inventory — it's a
  custom copy/paste bubble, not a widely-used third-party component with existing interop war
  stories to search for.
- React 18→19 (bundled into Phase 3) is scope the audit didn't size — treat it as its own
  sub-migration with its own read-through of `client/src/**`, not a drive-by version bump.
- Kotlin 2.1.20 is a major-version jump from 1.9.24 for a project with two native deps pinned
  specifically to stay *below* that line — re-verify no other native dep in the tree has the
  opposite problem (needs ≥2.x, incompatible with staying on 1.9.24 during Phase 1/2).

---

## 5. Notifee — separate, do-it-sooner recommendation

Independent of the RN new-arch timeline. Verified rather than assumed:

- Upstream `@notifee/react-native` was archived by Invertase on **2026-04-07**. Last release:
  **v9.1.8** — the exact version already pinned in this repo's `package.json`. There is no future
  patch coming from upstream, including for any future RN compatibility break; this repo is
  already standing on the last rung.
- The archived repo's own README names **`react-native-notify-kit`** as the maintained,
  API-compatible successor, built as real TurboModules (not just interop-layer-compatible) — so it
  is a genuine head start on Phase 2, not just a lateral swap.
- Maturity check, not taken on faith: single maintainer (Marco Crupi), package created
  **2026-04-04** (so as of this writing it's roughly **3.5 months old**), **41 published versions**
  in that span (very high release cadence — reads as active and responsive to bugs, but also as a
  package still finding its stable shape), **175 GitHub stars**, **11 forks**, **0 open issues**
  (either genuinely clean or issues are being triaged elsewhere/fast — not independently confirmed
  which), **~14,700 weekly npm downloads** (real adoption, not a toy project). Minimum RN version
  claimed is 0.73, with active development reportedly targeting 0.85.x.
- **Honest read:** this is a credible, currently-necessary migration (there is no alternative
  upstream), but "credible" is not "battle-tested" — a single-maintainer package three and a half
  months old carrying every user's push-notification path is a real bus-factor risk, independent of
  its technical quality. Recommend: migrate off archived-notifee soon (it already has zero forward
  path regardless of the RN migration), but pin the exact adopted version, keep the old notifee
  integration code diffable/revertible for one release cycle, and re-check the fork's issue tracker
  immediately before adopting (this plan's numbers are a snapshot, not a standing guarantee).
- This work does **not** need to wait for the new-arch migration — notifee (both old and the fork)
  runs under RN 0.76 today. Sequence it as an independent, near-term PR.

---

## 6. Estimates

| Phase | Estimate | Note |
|---|---|---|
| 0 — FGS soak test | 0.5–1 day | Mostly waiting/observing a forced timeout, not writing code. |
| 0.5 — FlashList v1 swap | **0.5–1 day** | **Cheapest step with a user-visible smoothness win. No dependency on anything else in this doc.** |
| Notifee → notify-kit | 2–4 days | API-compatible per the fork's own claim, but every notification surface needs a real device pass (foreground service styles, full-screen intents — this app's push is content-free/UnifiedPush-routed, which is a less common code path for any fork to have tested well). |
| 1 — RN 0.76→0.81, arch off | 1–2 weeks | Five sequential minor-version bumps, each with its own upgrade-helper diff; this app's ~20 custom native modules and Tor JNI layer put it toward the "enterprise app" end of general RN-upgrade estimates, not the "small app" end. |
| 2 — flip new-arch on 0.81 | 1–2 weeks | Dominated by the Phase 2 module-by-module verification list, especially the two Tor-adjacent checks. |
| 3 — 0.82+, arch removed | 3–5 days | Should be small **if** Phase 2 is genuinely clean — this phase is mechanical (version bump + the bundled Kotlin/Gradle/targetSdk moves) rather than exploratory, assuming no new interop surprises appear that weren't visible with the flag reversible. |
| **Total, Phases 1-3** | **~4–6 weeks** | Consistent with general "enterprise app" RN new-arch migration estimates for a codebase this size, and this app is native-module-heavy even by that standard. |

---

## Sources consulted

- [React Native 0.82 - A New Era](https://reactnative.dev/blog/2025/10/08/react-native-0.82) (reactnative.dev, official)
- [React Native 0.83 release notes](https://reactnative.dev/blog/2025/12/10/react-native-0.83) (React 19.2, confirms 0.82 shipped 19.1.1)
- [Issue #54430 — Removing `newArchEnabled` might cause issues with old libraries](https://github.com/react/react-native/issues/54430)
- [reactwg/react-native-new-architecture Discussion #175 — An Update on the New Renderer Interop Layer](https://github.com/reactwg/react-native-new-architecture/discussions/175)
- [Issue #42101 — startTransition doesn't defer rendering of Suspense fallback](https://github.com/facebook/react-native/issues/42101)
- [FlashList v2 migration guide](https://shopify.github.io/flash-list/docs/v2-migration/) (Shopify, official)
- [FlashList v2: a ground-up rewrite for React Native's New Architecture](https://shopify.engineering/flashlist-v2) (Shopify engineering blog)
- [React Native Reanimated — Compatibility table](https://docs.swmansion.com/react-native-reanimated/docs/guides/compatibility/)
- [Issue #8235 — Crash on first start (Reanimated 4 supports only the New Architecture)](https://github.com/software-mansion/react-native-reanimated/issues/8235)
- [Notifee is Archived. Here's a Maintained, New-Architecture Drop-in Replacement](https://dev.to/marco_crupi/notifee-is-archived-heres-a-maintained-new-architecture-drop-in-replacement-3ib5)
- [marcocrupi/react-native-notify-kit](https://github.com/marcocrupi/react-native-notify-kit) (GitHub repo, README + stats)
- [react-native-notify-kit npm registry data](https://registry.npmjs.org/react-native-notify-kit) and [npm download-count API](https://api.npmjs.org/downloads/point/last-week/react-native-notify-kit) (fetched directly, not summarized secondhand)
- [invertase/notifee releases](https://github.com/invertase/notifee/releases) (confirms v9.1.8 = last release)
- [Issue #52423 — incompatible AGP version after enabling New Architecture](https://github.com/facebook/react-native/issues/52423)
- [Issue #512 — teslamotors/react-native-camera-kit New Architecture / Unimplemented `<CKCamera>`](https://github.com/teslamotors/react-native-camera-kit/issues/512) (closed 2025-02-11, closing comment: "new architecture is now merged #672 ... Agreed. Closing." — confirms camera-kit is **not** a live Fabric risk, contrary to an earlier draft of §2's table)
- [teslamotors/react-native-camera-kit releases](https://github.com/teslamotors/react-native-camera-kit/releases) (v14.1.0 "Added New Architecture" Nov 2024; v16.0.0 "Fabric/new arch support was revamped" Sep 2025 — installed pin `^18.0.0` postdates both by years)
- This repo, read directly: `client/package.json`, `client/android/build.gradle`, `client/android/app/build.gradle`, `client/android/gradle.properties`, `client/android/gradle/wrapper/gradle-wrapper.properties`, `client/android/app/src/main/java/com/stiq/client/MainApplication.kt`, `StiqSyncService.kt`, `StiqFgsBudget.kt`, `NoCabViewManager.kt`, `StiqArtiModule.kt`, and every `Stiq*Package.kt` in that directory.
