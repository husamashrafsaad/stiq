# HANDOFF — iOS build brought up to date with Android (2026-07-23/24)

**Branch:** `claude/ios-android-compatibility-6fb324` · **HEAD:** `50e5d3d` (= `origin/master` 8fd27eb + this 1 commit) · **Worktree:** `/Users/eliamalallah/Stiq/.claude/worktrees/dazzling-euclid-2569d0`

## TL;DR
Goal: "make iOS compatible with all the features added to Android" → "bring the iOS build up to date."
iOS & Android share ONE RN 0.76.5 tree, so this = iOS-specific behavior/native-config gaps in shared code, NOT porting features. All confirmed gaps fixed and **committed as `50e5d3d`**. Verified: `tsc` clean · `jest` 3992 pass/1 skip/0 fail · `eslint` 2 pre-existing errors (test files) / 0 new · **iOS `xcodebuild` BUILD SUCCEEDED** · app installs+launches+renders on the iPhone 17 Pro sim (reanimated crash fixed, validated live).

## What was wrong & what got fixed (all in `50e5d3d`, 26 files)

1. **🔴 CRITICAL — reanimated was never linked on iOS.** `react-native-reanimated` 3.16.7 is imported app-wide by `src/ui/Press.tsx` (the UI-smoothness "Press migration"), babel plugin active, but `ios/Podfile.lock` had ZERO Reanimated pods (added after the last iOS `pod install`). App crashed on first render ("Native part of Reanimated doesn't seem to be initialized"). **Fix:** ran `pod install` (with `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer`, system CocoaPods 1.16.2) → `RNReanimated 3.16.7` (+worklets) now in `client/ios/Podfile.lock` (+92 lines). `ios/Pods/` is gitignored; only Podfile.lock committed.
2. **New iOS native module `StiqFiles`** — `client/ios/stiq/StiqFiles.swift` + `.m`, registered in `client/ios/stiq.xcodeproj/project.pbxproj` (classic pbxproj, objectVersion 54, hand-added in 4 sections mirroring StiqPow). iOS counterpart of Android `StiqFilesModule.kt`. Restores Events `.ics` add-to-calendar (`EventDetailHost.tsx:150`) + guest `.csv` export (`EventsOrganizerHost.tsx`) that silently no-op'd on iOS (`fileExport.ts` returns false when module absent). Uses `UIActivityViewController` share sheet (.ics→Calendar, .csv→Files/Mail); resolves filename on completion, rejects on cancel. Privacy-preserving (no exposed Documents dir).
3. **`onionbrowser`** added to `client/ios/stiq/Info.plist` `LSApplicationQueriesSchemes` — without it `StiqWebProxy.canOpenURL("onionbrowser://")` always returned false → "open in Onion Browser" hand-off dead.
4. **`geo:` maps hand-off** — `EventDetailHost.tsx` `onOpenMap`: `geo:` is Android-only → iOS now opens `http://maps.apple.com/?q=` (+ `.catch()` so it's not an unhandled rejection).
5. **Keyboard avoidance — 20 surfaces.** iOS doesn't resize for the keyboard (Android manifest `adjustResize` does). Applied `KeyboardAvoidingView behavior={Platform.OS==='ios'?'padding':undefined}` + `keyboardVerticalOffset={ios?0:undefined}` to composers/sheets/dialogs, and `automaticallyAdjustKeyboardInsets={Platform.OS==='ios'}` to scroll forms. Files: ConversationView, GroupView, ChannelView, ChannelPostView, LogPostView, MainScreen (×2: thread-overlay composer + join-note), MessageComposer (link modal), BanSheet, RemovalSheet, EventSheets(ApplySheet), ManageSheets(MessageSheet), EventEditorScreen, InboxList, CreateChannel, ChannelDetail, EditChannelModal, CoverColorsSheet, RelaysSheet, ConnectionSheet, SettingsScreen(PIN dialog + main scroll).

## Deliberately NOT done (documented deltas)
- **Native iOS `StiqRsaMath`** — iOS falls back to pure-JS `RealBlindRsa` (functionally identical, perf-only delta on wallet refills). `blindrsaFast.ts` `createBlindRsa()` → `isNativeRsaMathAvailable()` false on iOS → RealBlindRsa. `finalize()` HARD-THROWS on PSS mismatch (no per-call fallback), so shipping unverifiable native bignum crypto is too risky. Same accepted precedent as `StiqSchnorr`.

## Verification (all green, redo any with the recipes below)
- `tsc --noEmit`: clean (exit 0).
- `jest`: 3992 pass / 1 skip / 0 fail — **confirmed with 3 consecutive clean idle runs.** NOTE: a low-rate flake exists in the FULL suite (a MainScreen suite fails ~intermittently, DIFFERENT one each time: authorNote.on / backRestoresScroll / tabSwipe). It's a PRE-EXISTING unguarded `InteractionManager.runAfterInteractions(setState)` in MainScreen racing unmount under CPU load — reproduces on pre-change code, each suite passes in isolation, and the KAV wraps are inert in tests (jest RN preset fires no keyboard events). NOT a regression. It only appeared while jest ran concurrently with Metro bundling + sim launch.
- `eslint`: 2 errors both PRE-EXISTING in test files (`OnboardingScreen.test.tsx` import/first, `research/fmd/prototype.test.ts` unused `dk`); 0 new. ~4300 pre-existing style warnings (repo isn't prettier-formatted).
- **iOS build:** `xcodebuild ... BUILD SUCCEEDED` — reanimated + StiqFiles compile & link, Info.plist valid.
- **Sim run:** installed + launched on iPhone 17 Pro (udid `962AB718-19C4-4464-A663-30B9C5E80D03`, bundle `com.stiq.client`). Renders the "Stiq." loading screen, `LOG Running "stiq"`, stable, no redbox. **Parks at loading screen because this environment BLOCKS Tor** (STIQ is Tor-only, no clearnet fallback) — environmental, not a code issue.

## OPEN ITEMS / decisions for the user
1. **Push + PR?** Branch is committed locally only. NOT pushed (push = publish; awaiting user OK). To do: `git push -u origin claude/ios-android-compatibility-6fb324` then `gh pr create --base master`.
2. **On-device keyboard smoke** — the ONE real remaining verification. Needs a Tor-reachable network/device to get past the loading screen and actually see composers lift, the Events export share sheet, etc. Two KAV wraps needed re-indentation (EditChannelModal, SettingsScreen PIN — event-swallowing `<Press>` cards that couldn't be replaced) → verify those two look right on device.
3. **Metro is still running** in the background (the sim app depends on it). Stop it when done: `lsof -ti :8081 | xargs kill`.
4. Optional: `StiqRsaMath` native iOS module later for perf parity (not required).

## ENVIRONMENT FACTS (critical for resuming)
- **Full Xcode 26.6** at `/Applications/Xcode.app`. `xcode-select -p` NOW points at it (user ran `sudo xcode-select -s /Applications/Xcode.app/Contents/Developer` this session — the iOS-Simulator MCP live panel needs that; `simctl`/`xcodebuild` also work via `DEVELOPER_DIR=` without it).
- **Worktree has NO `client/node_modules`.** This session ran `npm ci --legacy-peer-deps` in `client/` to create a correct tree (the @noble/hashes v1.8.0-at-top trap: `npm run verify-deps` must print "✓ … resolves the blind-RSA sub-paths"). If node_modules is gone after compact, re-run `npm ci --legacy-peer-deps`.
- **DON'T run `prettier --write`** on repo files — `.prettierrc.js` has no printWidth (defaults 80) but the code is written ~115 wide and eslint doesn't hard-enforce it, so prettier reflows ENTIRE files (700-line diffs). Keep edits minimal; wrap without re-indenting children.
- **KAV offset is 0 everywhere and that's the ONLY correct value** — MainScreen's `topInset` state was REMOVED; full-screen overlays now sit below the notch via the tab-stage origin (window coords). Referencing topInset = compile error. (Supersedes the topInset guidance in the older rn-safe-area memory for MainScreen.)
- **Metro multi-worktree gotcha:** all worktrees grab :8081 + share $TMPDIR → haste collision resolves @noble/hashes to the wrong worktree. Clean start: `watchman watch-del-all; rm -rf $TMPDIR/metro-* $TMPDIR/haste-*; npx react-native start --reset-cache`.

## RESUME RECIPES
```sh
# verify JS
cd client && npm ci --legacy-peer-deps   # only if node_modules missing
npx tsc --noEmit && npx jest             # jest: run when machine idle (Metro off) to avoid the flake

# iOS build (Tor compiles from source first time; derivedData cached at client/ios/build)
cd client/ios
DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer pod install   # only if Podfile/deps changed
DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer xcodebuild \
  -workspace stiq.xcworkspace -scheme stiq -configuration Debug -sdk iphonesimulator \
  -destination 'id=962AB718-19C4-4464-A663-30B9C5E80D03' -derivedDataPath build \
  CODE_SIGN_IDENTITY="-" CODE_SIGNING_REQUIRED=YES CODE_SIGNING_ALLOWED=YES build
  # ^^ MUST ad-hoc sign (NOT CODE_SIGNING_ALLOWED=NO) so client/ios/stiq/stiq.entitlements
  #    (keychain-access-groups) embeds. Without it SecItem fails errSecMissingEntitlement (-34018),
  #    the keystore read on boot rejects, and the app pins on the splash forever. See the
  #    ios-keychain-entitlement-boot memory. Xcode's GUI ad-hoc signs automatically.

# run on sim (needs Metro rooted in THIS worktree)
cd client && RCT_METRO_PORT=8081 npx react-native start --reset-cache &   # background
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
xcrun simctl install 962AB718-19C4-4464-A663-30B9C5E80D03 ios/build/Build/Products/Debug-iphonesimulator/stiq.app
xcrun simctl launch  962AB718-19C4-4464-A663-30B9C5E80D03 com.stiq.client
# live panel now works: iOS-Simulator MCP `attach` (xcode-select is fixed)
```

## Related memory (persists across sessions)
`ios-parity-round-2026-07-23.md` (this round) · `ios-android-parity-sync-2026-07-19.md` (prior round, NEVER merged — superseded) · `stiq-posting-gate-and-pipeline.md` · `rn-safe-area-nesting-island.md`.
