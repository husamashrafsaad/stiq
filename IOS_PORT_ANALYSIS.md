# Making STIQ work on iPhone — a first-principles analysis

**Date:** 2026-07-15 · **Against:** master @ `c894a3b` · **Status:** analysis, no code changed

---

## 0. The thesis

Your ~130,000 lines of TypeScript are already cross-platform and move to iOS for free.

Your problem is 5,511 lines of Kotlin, which encode two assumptions iOS forbids:

1. **that you may keep a process alive** (a foreground service holding a Tor daemon), and
2. **that you may install software without a gatekeeper** (a sideloaded APK).

Everything else — 11 missing native modules — is mechanical translation with a working
reference implementation and a pre-written JS contract.

And `client/ios/` is not the head start it looks like. It is a **2026-06-27 snapshot that has
drifted 58 commits behind**, and it contains **three independent, silent, fatal defects**. It
would build green, launch, render onboarding, bootstrap Tor to 100% — and never reach your relay.

> **The inversion that governs this whole project: risk is inversely proportional to code volume.**
> 130k lines port for free. The ~500 lines of liveness logic don't port at all.

---

## 1. First principles: what actually differs between the platforms

Strip the API names away. For *this* app, Android and iOS differ on exactly four axes:

| Axis | Android | iOS | Portable? |
|---|---|---|---|
| **Compute** — JS, crypto, protocol, UI | Hermes | Hermes | **Identical.** Free. |
| **Platform services** — keystore, sqlite, camera, mic, KDF | Kotlin APIs | Swift APIs | **Translatable.** Bounded, boring. |
| **Process liveness** | You may keep a process alive with a notification | **You may not** | **No. Re-architecture.** |
| **Install channel** | Anyone | **Apple only** | **No. Product decision.** |

Axes 1–2 are ~99% of the code and ~25% of the risk. Axes 3–4 are ~1% of the code and ~75% of
the risk. Every scheduling instinct you have from the Android work will mislead you here.

---

## 2. The state of `client/ios/` — a Potemkin port

`README.md` claims the iOS app "compiles in Release and runs on the iOS 26.5 simulator, rendering
the onboarding flow" with five modules "ported one-for-one … with identical JS contracts."

That was true on **2026-06-27**. The evidence that it stopped being true:

| | Android | iOS |
|---|---|---|
| Native code | 5,511 lines Kotlin, 18 modules | ~890 lines Swift, 5 modules |
| Commits to native | **58** (latest 2026-07-11) | **1** — and it was a 7-line Podfile *comment* |
| Last Swift edit | — | **2026-06-27** |

The one commit that touched `client/ios` since June is `63a8c09`, *"onion-auth correctness"* —
which added onion-auth to Android and touched iOS by appending a comment to the Podfile.
`Podfile.lock`'s recorded `PODFILE CHECKSUM` (`da6cfb32…`) no longer matches the Podfile's actual
SHA-1 (`e95dca00…`): **`pod install` has not run since.** There is no Mac.

### Why "incomplete" undersells it: it fails *silently*

There are **19 optional native seams** in the JS layer, every one shaped
`(NativeModules as {StiqX?: T}).StiqX` with a graceful fallback. On Android the module is always
there, so the fallback is an impossibility guard. **On iOS, every one of those guards becomes the
default path.** The app doesn't crash. It quietly does the wrong thing.

**Three silent killers, any one of which is fatal:**

1. **Onion client-auth is entirely absent from iOS.** Zero hits for `ClientOnionAuthDir` /
   `auth_private` across `ios/` and `native/ios/`. Android writes `<host>.auth_private` before
   boot (`StiqTorModule.kt:695-723`). `StiqTor.swift:71-72` reads exactly two keys from the config
   dictionary — `transport` and `bridgeLines` — and Swift's `as?` silently yields `nil` for
   `onionAuth`, `onionAuthExtra`, `dataDir`, and `socksPort`. Your relay is a **members-only
   auth-gated onion**. The daemon boots keyless and every dial dies with
   `0xF4 MISSING client authorization`.
   *This is the exact bug that cost days on Android (`TOR_RENDEZVOUS_PLAN.md` §0.5) — except there
   it was a race that escalation accidentally papered over, and on iOS it is permanent.*

2. **`StiqSocket.swift` breaks the JS contract twice.** It implements `connect(url, socksHost,
   socksPort)` — 3 args (`StiqSocket.swift:46-51`). The contract requires 6 (`socketId, url,
   socksHost, socksPort, socksUser, socksPass`, `torSocket.ts:18-25`) — the SOCKS credentials that
   drive Tor's `IsolateSOCKSAuth` circuit isolation. Worse, it emits `{type, data?}` with **no
   `socketId`**, and `torSocket.ts:116` filters on `event.socketId !== socketId`. That comparison
   is always `undefined !== 'stiq-socket-N'`: **100% of relay messages are silently dropped.**

3. **11 Android modules have no iOS implementation** (§5). Four Swift scaffolds sit in
   `client/native/ios/` **on disk but referenced nowhere in `project.pbxproj`** — they ship in zero
   builds. One of them, `native/ios/StiqTorModule.swift`, is `@objc(StiqTor)`: a bridge-name
   collision with the real module if anyone ever adds it to the project. **Delete that directory.**

Plus stale-drift artifacts: `Podfile.lock` predates four shipping deps (notifee, camera-kit,
image-picker, svg — none appear in it); `IPHONEOS_DEPLOYMENT_TARGET` is still the RN template's
15.1; `stiqTests` carried `org.reactjs.native.example.*` (fixed 2026-07-25 → `com.stiq.client.tests`);
`Info.plist` still declares the
`stiq://cred-resp` deep link that Android **removed as dead, BROWSABLE attack surface**
(`AndroidManifest.xml:65-67`); and `docs/HANDOFF.md` undercounts the Android surface by 9 modules.

---

## 3. What ports for free (the good news, and it's most of the app)

- **`client/src/` (126,759 lines) + `App.tsx` (3,524)** — the entire product. Unchanged.
- **The full jest suite** — it mocks natives; runs identically.
- **`relay/` (Go), `issuer/`, `deploy/`** — untouched. iOS is a client-only concern.
- **Wire protocol** — event kinds, blind tokens, NIP-44/17, moderation. Unchanged.
- **`op-sqlite` + SQLCipher** — first-class on iOS.
- **`nostr-tools`, `@noble/*`, `@cloudflare/blindrsa-ts`** — pure JS on Hermes.
- **`StiqKeystore.swift`** — already correct: Keychain generic-password with
  `kSecAttrAccessibleWhenUnlockedThisDeviceOnly` (no iCloud sync, no cross-device restore).
- **`StiqPow.swift`** — byte-exact CommonCrypto port. The cleanest work in the tree.
- **`StiqSocket.swift`'s *shape*** — the hand-rolled SOCKS5+WS-over-raw-socket design is right and
  mirrors Android's (both avoid OkHttp/URLSession for the same documented reason). Only its
  signature is wrong. Cheap fix.
- **The torrc knobs** — identical strings across platforms.
- **Safe-area / notch handling already works on iOS — and is the *reverse* of the assumed risk.**
  `react-native-safe-area-context` is absent, but the app uses RN-core `SafeAreaView` at 10 sites
  (`App.tsx:250`, `MainScreen.tsx:1643`, `LockScreen.tsx:66`, …). That component is natively
  `safeAreaInsets`-backed **on iOS** and an inert plain `View` on Android. Dynamic Island and the
  home indicator are handled today; **Android is the under-served platform here.**
- **`op-sqlite`'s SQLCipher config works on iOS unchanged.** `package.json`'s
  `"op-sqlite": {"sqlcipher": true}` is read by op-sqlite's own podspec, which sets
  `SQLITE_HAS_CODEC` / `OP_SQLITE_USE_SQLCIPHER=1` on the iOS pod build. `Podfile.lock` already
  resolved `op-sqlite (11.4.9)` against it. No DB path logic lives in JS at all (zero hits for
  `getFilesDir` / `/data/data` / `DocumentDirectoryPath` across `src/`), and the cache key is 32
  random bytes in the Keystore — **not** PIN-derived. Nothing to port.
- **Blind-RSA enrollment is portable by construction.** `src/onboarding/webcryptoShim.ts` is a
  from-scratch pure-TS SubtleCrypto shim (DER/ASN.1, MGF1, EMSA-PSS, bigint modPow) that
  *deliberately* avoids native crypto — its own comment says `react-native-quick-crypto`'s OpenSSL
  `.so` "collides with op-sqlite's." That decision pays off here. (See §4.7 — the collision it
  dodged has an iOS cousin.)

**Two corrections worth making explicit — neither needs porting:**
- **`StiqBiometric`** is 79 lines compiled into the APK with **zero TypeScript call sites** —
  `src/lock/README.md:4-5`: *"There is no biometric unlock path anywhere in this codebase."*
- **`react-native-camera-kit` is dead on both platforms** — zero imports anywhere in `src/`. The
  `AndroidManifest.xml:20-21` CAMERA permission ("QR code scanner: read join codes") corresponds to
  no live code path; join codes are **clipboard-paste only** (`OnboardingScreen.tsx:612-613`). So
  `NSCameraUsageDescription` is likely unnecessary — but `NSMicrophoneUsageDescription` and the
  photo-library strings are not (§4.8).

---

## 4. What needs *separate architecture*, not translation

### 4.1 Liveness — the one that actually matters

Android holds a Tor daemon alive with a stack that has no iOS analog at any level:
a `:tor`-process foreground service (`AndroidManifest.xml:100-105`), `stopWithTask=false`,
`targetSdk` pinned at 34 **with a build-time `GradleException` tripwire** blocking 35+ (API 35 puts
a 6h/24h timeout on `dataSync` FGS), a battery-optimization exemption, a `__OwningControllerProcess`
dead-man's switch, and `TOR_DORMANCY=true` (live) — which on backgrounding sends `SIGNAL DORMANT`
and **keeps the daemon, socket, and circuits alive indefinitely**.

iOS gives you ~30 seconds and then suspends the process. Sockets freeze, then die. There is no
foreground service. This is not a missing API — it's a different execution model.

**The good news: the iOS liveness model already exists in your codebase.** It's the
`TOR_DORMANCY=false` path — `teardownTor()` → `runCascade()` cold reconnect (`App.tsx:1249-1254`).
That path previously *shipped*, so it's tested. The work is to make `TOR_DORMANCY` a **platform
capability rather than a global const**, and let iOS take the pre-existing cold path.

**The consequence is the real cost:** iOS pays cold-reconnect on *every* foreground. Which makes
the Android team's 4m16s → 17.1s cold-start fix the single most valuable prior work for this port —
and also means **17s per app-open is still not "as smooth as a Samsung."** iOS needs cold-start
investment Android never needed: persist the consensus, pre-warm, target sub-5s.

> **The tell, in one line:** `StiqTor.swift:101` sets `AvoidDiskWrites 1`. Android deliberately
> does **not**. On Android the daemon never restarts, so the knob is free. On iOS you restart
> constantly, and suppressing disk writes fights the consensus caching that makes restarts fast.
> **The same knob has opposite value on the two platforms.** Parity is the wrong goal; equivalence
> is the goal.

### 4.2 Background sync — accept the loss

`WorkManager` gives guaranteed jittered periodic wakes running an 85s headless JS sync.
iOS `BGTaskScheduler` gives ~30s, opportunistic, and **React Native has no `HeadlessJsTask` on iOS
at all**. `StiqWorkManager.swift` schedules real tasks; `AppDelegate.mm:26-29` just re-submits and
calls `setTaskCompletedWithSuccess:YES`. Nothing runs. The module's own doc admits it.

**Honest answer: iOS syncs on foreground only.** Don't fake it.

### 4.3 The WebView — actually *good* news

`config.ts:281-282` says reader-mode is *"the only mode on iOS (WKWebView can't be SOCKS-proxied)."*
**That was true when written and is obsolete as of iOS 17.**
[`WKWebsiteDataStore.proxyConfigurations`](https://developer.apple.com/documentation/webkit/wkwebsitedatastore/proxyconfigurations-cdc1)
+ [`ProxyConfiguration`](https://developer.apple.com/documentation/network/proxyconfiguration/init(socksv5proxy:))
(SOCKSv5 *and* HTTP CONNECT) ship in iOS 17.

Android already points its WebView at Tor's **`HTTPTunnelPort`** via `ProxyController`. That same
torrc knob (`StiqTorModule.kt:1502`) feeds `ProxyConfiguration(httpCONNECTProxy:)` on iOS. Bump the
deployment target 15.1 → 17.0 and **iOS gets full-page browsing at parity.**

Bonus: `URLSessionConfiguration.proxyConfigurations` means `StiqHttp` on iOS can be ~40 lines of
URLSession instead of Android's 323 lines of hand-rolled SOCKS5+TLS+SNI+hostname-verification —
**with correct certificate validation for free.**

*(Keep `StiqSocket` hand-rolled regardless — the relay WebSocket path is battle-tested and OkHttp's
equivalent had a documented frame-drop bug over SOCKS-proxied onions. Don't re-risk it.)*

**This matters more than it first looks, because today link-opening is *doubly* dead on iOS.**
Full-page mode is gated `Platform.OS === 'android'` (`SafeWebView.tsx:137`), and its documented
fallback — "the ONLY mode on iOS" — is reader mode, which routes through `readerMode.ts` →
`torHttp` → **the missing `StiqHttp`**. Both paths are out. Every link chip in the feed, DMs, and
channels lands on `SafeWebView.tsx:173` (*"Connect Tor to open links"*). Porting `StiqHttp` fixes
the fallback; `proxyConfigurations` lifts the JS gate. Do both and links work properly on iOS.

### 4.7 A predicted build failure worth knowing about before you hit it

`android/app/build.gradle:160-168` carries `pickFirst '**/libcrypto.so'` / `'**/libssl.so'` — a
merge-conflict fix because **op-sqlite/SQLCipher and tor-android each ship their own OpenSSL.**

iOS has the same collision waiting: `pod 'Tor'` builds openssl/libevent **from source**, and
op-sqlite links SQLCipher. Whether it bites depends on whether SQLCipher-on-iOS uses CommonCrypto
(its Apple default) rather than OpenSSL — in which case there's no clash. **This is unverified and
cheap to check**, and it's exactly the class of problem that only appears the first time anyone runs
`xcodebuild`. Expect it in Phase 1; don't be surprised by it.

### 4.8 Permissions — two things that will bite immediately

- **`Info.plist` has zero usage-description strings.** No `NSMicrophoneUsageDescription`,
  `NSPhotoLibraryUsageDescription`, `NSPhotoLibraryAddUsageDescription`. On iOS a missing string
  isn't a permission-denied callback — **the OS terminates the process** the moment a protected API
  is touched. The instant `StiqAudio` or `react-native-image-picker` goes live, the app hard-crashes
  on first use. (`NSCameraUsageDescription` is probably not needed — camera-kit is dead code.)
- **iOS will never ask for notification permission.** `PermissionsAndroid.POST_NOTIFICATIONS` is
  requested at `App.tsx:202-203`, but **`requestPermission()` is called nowhere in the codebase** —
  despite `@notifee/react-native` exposing it and jest mocking it. On iOS, notifications simply
  never appear, silently. Same pattern as everything else: the Android path exists, the iOS one was
  never written, and nothing fails loudly.

### 4.4 Push — take the free alignment

UnifiedPush is an Android/Linux distributor-app concept. iOS offers **APNs or nothing**. APNs means
Apple issues a device token, and **Apple learns which devices run your community and when they
receive messages** — plausibly a worse leak than anything else in your threat model, and subject to
legal compulsion.

**`PUSH_UNIFIEDPUSH = false` today** (`config.ts:77`), and push is a strict subset of in-app
notifications. So: **ship iOS with no push.** It costs nothing now, and it's the
anonymity-preserving choice *and* the cheap choice. Those rarely coincide — take it.

### 4.5 Updates — already free, but the consequence is permanent

`StiqUpdate` (563 lines) drives `PackageInstaller`. App Store Guideline 2.5.2 forbids downloading
executable code — this module can never exist on iOS. **`APK_UPDATES = false` today**, so nothing
is lost.

But architect around the consequence: **an Android hotfix ships in an hour; an iOS one ships after
review.** For a security product that's a response-time regression. Your levers become server-side
(relay-advertised capabilities, kill switches), not client updates.

### 4.6 Distribution & anonymity — the one no code fixes

Android: a sideloaded APK. Nobody knows who has it.

iOS: **the App Store ties possession of STIQ to an Apple ID, permanently, in purchase history.**
For a threat model built around device seizure and state-level adversaries, "is STIQ in your
purchase history" is a qualitatively new exposure that none of your crypto touches. There is no
anonymous App Store.

| Channel | Reality |
|---|---|
| App Store | Apple ID linkage, review, ~24-48h updates |
| TestFlight | Worse — email required, 90-day builds, 10k cap |
| Enterprise cert | Apple forbids public distribution; revocation bricks every install |
| Ad-hoc | 100 devices/yr, UDID registration |
| EU alt-marketplace (DMA / AltStore PAL) | Real, and **EU-only** |

**This is a product decision that should be made before the engineering, because it may determine
whether the engineering is worth doing at all.**

Review specifics you will hit:
- **Guideline 1.2 (UGC)** needs filtering, reporting, blocking, contact. You have all four — but
  you must **demo** them, which means handing Apple a working invite into a live community. Budget
  a sandbox relay + a dedicated review community.
- **No usage-description strings exist** in `Info.plist` — automatic rejection the moment the
  camera/mic pods link. Needs `NSCameraUsageDescription`, `NSMicrophoneUsageDescription`.
- **`PrivacyInfo.xcprivacy` is template-derived** — doesn't cover Keychain or the unlinked pods.
- **Export compliance** — `ITSAppUsesNonExemptEncryption` + self-classification.
- **Tor itself is fine** — Onion Browser ships on the App Store.

---

## 5. "Just as smooth as a Samsung" — the honest answer

**The hardware is on your side.** Same Hermes, same bytecode; an A-series core beats a Snapdragon
on single-thread JS, and every known bottleneck here (warmKind score-pass, composer lag, feed
ingest) is JS-thread-bound. **At native parity, an iPhone should beat the S23 Ultra.**

**Today it would lose badly** — because the 11 missing modules are *precisely* the ones added to
fix the performance bugs you already hunted down:

| Missing module | iOS fallback | Cost |
|---|---|---|
| `StiqKdf` | pure-JS PBKDF2 × 100k in Hermes | **multi-second freeze on every unlock** — and auto-lock is 1 minute |
| `StiqSchnorr` | `nostr-tools` `verifyEvent` | several ms/event — the ingest floor during a relay burst |
| `StiqKeystore.multiGet` | N × `getItem` | ~25-30 bridge hops at init instead of 1 |
| `StiqPow` | JS chunked miner | slow DM send |
| `StiqHttp` | **throws** | no images, link previews, uploads, Safe Browsing |
| `StiqImage` | **throws** | no picture posting at all |
| `StiqAudio` | absent | no voice notes |

Read `nativeKdf.ts:34` and `:47` together:

> *"True in a correctly-built app: the native module is always registered (**MainApplication**)."*
> *"a byte-identical pure-JS fallback (slow on Hermes, **never reached in a shipped build**)"*

`MainApplication` is Android-only. On iOS that fallback is the **only** path. Those two comments
are the entire problem in miniature: **the JS layer's fallbacks were written as impossibility
guards, and iOS turns every one of them into the default.**

And where a capability check *does* exist, it isn't wired: **`voiceSupported()`
(`voiceRecorder.ts:29-36`) has zero callers anywhere in the codebase.** `VoiceComposer` mounts on
the organizer's `allowVoice` policy — a *community* check, not a *device* check — so on iOS the
record button renders as live and throws on tap (`voiceRecorder.ts:67`). The narrower
"import audio" affordance *is* correctly gated (`VoiceComposer.tsx:39`). One is checked, the other
isn't; nobody noticed, because nobody has run it on an iPhone.

Cosmetic parity is in better shape than expected: **`src/ui/typography.ts:13-19` already does this
correctly** — `Platform.select({ios: 'Menlo', android: 'monospace'})` and
`Platform.select({ios: 'Georgia', default: 'serif'})`. The issue is only that ~15 call sites bypass
the `fonts.mono` constant with a bare `fontFamily: 'monospace'` literal (`SettingsScreen.tsx:1354`,
`ChannelDetail.tsx:454`, `GradientMaker.tsx:458`, `ErrorBoundary.tsx:77`, …). On iOS that's not a
valid family name; the exact fallback (Courier vs. system font) is **unverified** — worth one
device check, but the fix is the same either way: route them through `fonts.mono`.

---

## 6. Framework: stay on React Native. Do not re-litigate.

`docs/adr/0001-frontend-framework.md` is still **"Proposed, not Accepted"** — gated on a spike
("start bundled Tor on a real iOS device, complete an obfs4 circuit, open a WebSocket to a .onion")
that **was never run**. Its escape clause reads: *"If any leg fails to bundle cleanly on iOS,
reopen this ADR and reconsider Flutter."*

**That clause is not triggered.** Bundling didn't fail — it was never attempted. `Podfile.lock`
carries real resolved checksums for `Tor (409.10.1)` and `IPtProxy (5.5.0)`, proving `pod install`
succeeded with them at least once. `StiqTor.swift` is competent, credible Tor.framework work
(cookie auth, bootstrap observer, the IPtProxy one-Controller-per-process singleton). It has never
been *compiled*, but nothing suggests it can't be.

Against a rewrite: every framework bridges Tor natively — Flutter's edge is precedent, not
capability. And a rewrite trades a **solved** problem (protocol: 130k lines, full jest suite) for
an **unsolved** one, while not touching liveness, which is the actual problem.

**Verdict: RN 0.76.5, New Architecture off, and do not upgrade RN during the port.** (RN 0.80+
deprecates the old arch — a real future migration, but doing both at once doubles the variables and
you won't know which change broke Tor.)

---

## 7. Workflow

**You cannot build this on Windows.** Xcode is macOS-only. That's not a preference to design
around; it's the binding constraint on everything above.

**Recommendation: a Mac mini M4 (~$599) + a real iPhone + Apple Developer Program ($99/yr).**

Why local rather than cloud CI — and this is a *security* argument, not a convenience one:

- The tree carries **34 hardcoded obfs4 bridge lines** (`bridges.ts:50-85`), onion-auth keys inside
  join codes, and relay SSH keys. Handing it to MacStadium/GitHub Actions is a threat-model
  decision. For this product, *where the source lives* is a security property.
- You cannot interactively debug a Tor bootstrap failure on a CI runner.
- **The simulator will lie about exactly what's hard**: background suspension, Keychain
  `ThisDeviceOnly` semantics, real cellular NAT, thermals, perf.

The simulator gets you the first ~60% (does it compile, does `TORThread` bootstrap, does onboarding
render). A physical device is required for the rest. $700 against a multi-week port is noise.

**And fix CI, because CI is why this drifted.** `.github/workflows/ci.yml` runs 4 jobs, all on
`ubuntu-latest`: typecheck, lint, jest, Go. **There is no `gradlew`, no `pod install`, no
`xcodebuild` anywhere.** Neither native shell has ever been built by CI. That's the mechanism
behind every finding in §2: for three weeks the iOS project could rot — contract drift, an unpodded
dependency, a stale lockfile — and every commit still went green. Note also that a passing jest run
says *nothing* about iOS: `jest.setup.js` mocks every native module identically for both platforms
by construction.

A macOS CI job that only runs `pod install && xcodebuild -sdk iphonesimulator` would have caught
most of §2 the day it appeared. Add it even if you keep the Mac local for real work — and consider
the same for `assembleDebug`, since Android is unguarded too.

---

## 8. The plan

**Phase 0 — Decide the product question. (Do this first; it's free.)**
Is Apple-ID-linked possession acceptable for your users? If not, the honest answers are EU
alt-marketplace distribution, or no iOS. Everything below is wasted if this is a no.

**Phase 1 — Unblock. (days)**
Mac mini, Apple Dev account, `pod install` (the lock is provably stale; it will re-resolve and pick
up the 4 missing pods), build the June-27 project against today's tree.
*Deliverable: does it still compile?* This is the cheapest information available and you have zero
of it today.

**Phase 2 — Run ADR-0001's spike, six weeks late. (~1 week)**
Fix the two silent killers first — **onion auth into `StiqTor.swift`**, and **`StiqSocket`'s arity +
`socketId`** — then prove: Tor bootstraps, obfs4 starts, and a WebSocket reaches the live `.onion`
**with auth**. That *is* the spike ADR 0001 demanded. Flip the ADR to Accepted, or reopen it.
**Nothing else should be built until this passes.**

**Phase 3 — The missing modules. (2-3 weeks, parallelizable, boring)**
Port: `StiqKdf`, `StiqSchnorr`, `StiqHttp` (URLSession + `proxyConfigurations`, ~40 lines),
`StiqImage` (`process`/`pixels`/`savePng`), `StiqAudio`, `StiqKeystore.multiGet`, `StiqWebProxy`
(`WKWebsiteDataStore.proxyConfigurations`, iOS 17+).
**Skip entirely:** `StiqBiometric` (dead code), `StiqPower` (no Doze on iOS), `StiqUpdate`
(forbidden), `StiqUnifiedPush` (no analog), `StiqArti` (inert spike), `NoCabView` (already solved
in JS). **Delete `client/native/ios/`** — 4 orphaned files and a bridge-name collision.
Each port has a working Kotlin reference, a written JS contract, and jest coverage.

**Phase 4 — The liveness re-architecture. (1-2 weeks — the only genuine design work)**
Make `TOR_DORMANCY` a platform capability, not a global const; iOS takes the pre-existing (and
previously shipped) teardown + cold-reconnect path. Then invest in cold start: persist the
consensus, drop `AvoidDiskWrites` on iOS, pre-warm. Target sub-5s reconnect on foreground.

**Phase 5 — Store readiness + the loose ends. (parallel with 3-4)**
Usage strings (`NSMicrophoneUsageDescription`, photo-library — §4.8), a real
`notifee.requestPermission()` call, wire `voiceSupported()` into `VoiceComposer`, PrivacyInfo,
export compliance, remove `stiq://cred-resp`, deployment target → 17.0, real bundle id on
`stiqTests`, route the stray `fontFamily` literals through `fonts.mono`, and a sandbox relay +
review community for Apple's reviewers.

**Throughout — add a macOS CI job** (`pod install && xcodebuild -sdk iphonesimulator`). Do this in
Phase 1, not Phase 5: it's what stops the port re-rotting the moment attention moves elsewhere,
which is precisely what happened to the last one.

---

## Appendix — evidence index

| Claim | Evidence |
|---|---|
| iOS frozen 2026-06-27 | `git log -- client/ios` → 2 commits; the 2nd (`63a8c09`) touched only `Podfile`, +7 comment lines |
| Android moved 58× since | `git log --oneline -- client/android/app/src/main/java` |
| `pod install` never re-ran | `PODFILE CHECKSUM: da6cfb32…` vs actual `sha1sum Podfile` = `e95dca00…` |
| Onion auth absent on iOS | `grep -rn "ClientOnionAuth\|auth_private" ios/ native/ios/` → zero hits; Android at `StiqTorModule.kt:695-723` |
| iOS ignores config keys | `StiqTor.swift:71-72` reads only `transport`, `bridgeLines`; contract at `src/tor/types.ts:28-56` |
| Socket contract broken | `StiqSocket.swift:46-51` (3 args) vs `torSocket.ts:18-25` (6); filter at `torSocket.ts:116` |
| 19 silent native seams | `grep -rn "NativeModules as {Stiq" src/` |
| KDF falls to JS on iOS | `src/lock/nativeKdf.ts:32-35, 49-57` |
| `native/ios/` orphaned | no `path = .*\.swift` refs to it in `stiq.xcodeproj/project.pbxproj` |
| Arti is dead | `StiqArtiPackage` absent from `MainApplication.kt:19-37`; `USE_ARTI_BACKEND=false` (`config.ts:173`) |
| Push/update already dark | `PUSH_UNIFIEDPUSH=false` (`config.ts:77`), `APK_UPDATES=false` (`config.ts:111`) |
| Dormancy is live | `TOR_DORMANCY=true` (`config.ts:94`), `App.tsx:2601-2623` |
| WKWebView proxying since iOS 17 | [WKWebsiteDataStore.proxyConfigurations](https://developer.apple.com/documentation/webkit/wkwebsitedatastore/proxyconfigurations-cdc1), [ProxyConfiguration](https://developer.apple.com/documentation/network/proxyconfiguration/init(socksv5proxy:)) |
| ADR still Proposed | `docs/adr/0001-frontend-framework.md` — "Status: Proposed (pending the Step-1 Tor spike)" |
| CI builds neither native shell | `.github/workflows/ci.yml` — 4 jobs, all `ubuntu-latest`; no `gradlew`/`pod install`/`xcodebuild` |
| Links doubly dead on iOS | `SafeWebView.tsx:137` (`Platform.OS === 'android'` gate) + reader-mode → `torHttp` → missing `StiqHttp` |
| No usage strings | `client/ios/stiq/Info.plist` — no `NS*UsageDescription` keys at all |
| iOS never prompts for notifications | `requestPermission` → zero hits across `src/` + `App.tsx`; Android path at `App.tsx:202-203` |
| `voiceSupported()` unwired | zero callers; `VoiceComposer.tsx:5` gates on organizer policy, not device capability |
| camera-kit is dead code | zero imports of `react-native-camera-kit` in `src/`; join codes paste-only (`OnboardingScreen.tsx:612-613`) |
| Fonts already handled | `src/ui/typography.ts:13-19` — `Platform.select({ios: 'Menlo', android: 'monospace'})` |
| SafeAreaView is iOS-native-backed | RN core; 10 call sites incl. `App.tsx:250` |
| OpenSSL collision precedent | `android/app/build.gradle:160-168` — `pickFirst '**/libcrypto.so'`, `'**/libssl.so'` |
