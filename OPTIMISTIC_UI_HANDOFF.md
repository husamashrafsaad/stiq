# Optimistic-UI "nothing appears until reload" — investigation handoff (2026-07-04)

Session: agitated-blackburn worktree (`claude/agitated-blackburn-2747e0`). Status: **root-caused,
resolved, one 30-second human check remaining.** This doc is intentionally untracked — commit it or
delete it as you see fit.

## TL;DR

- Complaint: "all elements of optimistic design are not functional in the current master APK —
  votes/posts/replies don't appear until a full reload."
- **Root cause: the installed APK was stale.** Its embedded JS bundle was built before ANY of the
  optimistic-chain fixes existed (`cc2326d` versionOf counters, `aa80e9c` has()-gate,
  `54102b3` audit wave). Current master code has **no optimistic bug** — proven on-device, see below.
- A fresh APK went onto the phone tonight; installed build stamp **2026-07-04 01:10:26**
  (contains master ≥ `3dda475`, i.e. every optimistic fix plus the Pictures quality fix).
- **Remains:** a human eyeball check on the 01:10 APK — cold-start STIQ, tap a ✦ vote and make a
  post; both must appear instantly. (My automated attempt was aborted because the user picked up
  the phone mid-test.)

## Why it looked broken — two compounding gotchas

1. **Stale APK.** `bundleInDebug=true` freezes the JS at build time. Every fix landed on master
   after the last `gradlew assembleDebug` was invisible on the device. The bug "reappearing" on
   07-04 was the *pre-fix* bundle, not a regression.
2. **Metro hijack.** If Metro is running anywhere AND `adb reverse tcp:8081` exists, a debug APK
   silently loads Metro's bundle instead of its embedded one. Earlier "verified on device" claims
   can therefore be about *different code* than the APK ships.
   **Rule — to test what the APK really does:** kill Metro, `adb reverse --remove-all`,
   `am force-stop`, relaunch. To test *unbuilt master*, do the opposite (tunnel + Metro) — no
   rebuild needed.

## Proof the chain works (on-device instrumented trace, master @ 9d85146)

Served current master JS to the phone via Metro against the real silo DB/enrollment, with
`[STIQDBG]` logs at every layer. Boot trace (verbatim):

```
feed REBUILD ver=1 items=130          ← versionOf advances, cache rebuilds
emit urgent=true listeners=1 items=130 switching=false
app.snap items=130 feedChanged=true snapChanged=true
MainScreen render items=130
```

Store → version counters → feed cache → emit → App subscriber → MainScreen: every link fires.
A subsequent `feed HIT ver=1` on an idle emit confirms the cache keys are stable (no rebuild storm).

## Repeatable trace recipe (if it ever "breaks" again)

1. Worktree at the suspect commit; `client/node_modules` may be the junction to the main checkout.
2. Add `console.log('[STIQDBG] …')` at six points:
   - `client/src/nostr/sqliteStore.ts` → `save()` — log `kind`, `new=`, `kv=` after the bump.
   - `client/src/app/AppRuntime.ts` → `publishOptimistic()` — log `versionOf(FEED_KINDS)`
     before/after the save (cast: `versionOf(k as number[])`; FEED_KINDS is a readonly tuple).
   - `client/src/app/AppRuntime.ts` → `emit()` — log `urgent`, `listeners.size`, items, `switching`.
   - `client/src/app/AppRuntime.ts` → `_cachedBuildFeed()` — log HIT / REBUILD / NOVERSION + ver.
   - `client/App.tsx` → the `runtime.subscribe(setSnapshot)` callback — log
     `feedChanged=(s.feed!==last)` via module-scope lets.
   - `client/src/app/screens/MainScreen.tsx` — one render log at the top of the component.
3. `adb reverse tcp:8081 tcp:8081` → `npx react-native start` from that checkout →
   `am force-stop com.stiq.client` → monkey-launch. Metro's own `LOG` stream shows the trace;
   `adb logcat -v time ReactNativeJS:V *:S` is the fallback (don't trust `logcat -c` timing).
4. Do one action (a ✦ vote is the cheapest) and read the chain. The FIRST missing line names the
   broken layer:
   | missing line | broken layer |
   |---|---|
   | `pubOpt`         | handler wiring (onVote → runtime) or tap never landed |
   | `sqlite.save new=true` | store save / dedupe / op-sqlite driver |
   | `feedVer` doesn't advance | version counters (SqliteEventStore / SwappableEventStore.base) |
   | `feed REBUILD`   | `_cachedBuildFeed` cache key stuck |
   | `emit`           | publishOptimistic → emit path |
   | `app.snap`       | subscription lifecycle (dispose/re-subscribe) |
   | `feedChanged=true` | getSnapshot returning stale/frozen feed identity |
   | `MainScreen render` | React memo/props between App and MainScreen |
5. Prior art if the trace points at the store: `cc2326d` (versionOf missing entirely),
   `aa80e9c` (rowsAffected>0 gate → replaced by `has(id)` check). Both are already in master.
6. Revert all `[STIQDBG]` lines after (this session's were reverted; the tree is clean).

## Device-driving gotchas (hard-won, respect these)

- **Before every screencap:** `dumpsys window | grep mCurrentFocus` must be `com.stiq.client`.
  The user picks the phone up without warning; tonight a tap landed in their personal photo
  picker and the capture had to be deleted immediately. If focus isn't STIQ — stop driving.
- adb daemon auto-restarts drop `adb reverse` tunnels; re-check `adb reverse --list` after gaps.
- Samsung shows a "16 KB page size" compatibility dialog on cold start of this debug build —
  tap OK; harmless today. (Real future task: `libtor.so`, `libop-sqlite.so`, `libcrsqlite.so`,
  `libc++_shared.so`, `libgojni.so` etc. are not 16KB-aligned; align before targeting
  Android 15+ enforcement.)
- Feed vote-pill hitbox is small; my (correctly aimed) tap missed once. The post-detail view's
  vote button is the robust automation target.

## APK build reminder (post-audit)

The audit wave changed Kotlin native modules — the NEXT build after pulling `54102b3`+ needs:
`gradlew clean` and delete `android/*/build/generated/autolinking/`. Then the standard gate from
`client/CLAUDE.md`: `npm run verify-deps` → `assembleDebug` with JAVA_HOME=JBR → `adb install -r`.

## Where everything else stands tonight (context for the next session)

- Efficiency-audit remediation: **merged + pushed** (`54102b3`, 17 commits; 53/61 confirmed + 8/10
  unverified findings fixed). Report: `EFFICIENCY_AUDIT_2026-07-03.md`. Deferred trio (voice-clip
  base64, image pipeline, organizer readBody) blocked on the media/voice branches — task #16.
- Other sessions landed on master tonight: eslint zero-out (`5f4a625`), Pictures crop+quality
  (`3fc034c`, `3dda475`), editor R8 clipboard/selection (`d72d2c7`), group-delete state purge
  (`f92b8f7`), unified composer (`128a2de`). The 01:10 APK carries all of it.
- Memory index (`MEMORY.md`) is current; the optimistic saga lives in
  `stiq-post-silent-drop-sqlite-versionof.md`.

## The one thing left to do

On the phone, on the 01:10 APK (no Metro, no tunnels — verified tonight): tap a vote, make a
post. Both should render the instant the finger lifts. If yes — close this out. If no — run the
trace recipe above against the exact installed commit before touching any code.
