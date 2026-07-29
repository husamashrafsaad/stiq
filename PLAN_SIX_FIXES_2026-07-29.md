
# STIQ — Six Verified Fixes: Authoritative Execution Plan

> ## ORCHESTRATOR CORRECTIONS — these override the body below
>
> The body was written by a synthesis agent from three strategy plans, three judge panels, and three
> implementation specs. It is sound, but four things in it are wrong or stale:
>
> 1. **master is `913470f9`, not `dafefb9e`.** `dafefb9e` is the revision stamped into the *deployed
>    relay binary*. Master moved twice after it (`79709bb0` organizer TDZ fix, `913470f9` the vc18
>    release). The relay was nonetheless genuinely current — `git log dafefb9e..master -- relay` is
>    empty. Item 6 changes that: it edits relay source, so a redeploy becomes **mandatory**.
>
> 2. **The zero-upgrade 16KB floor is 5 libs, not 3.** The body credits only the CMake linker-flag
>    injection (`libreanimated`, `libworklets`, `libop-sqlite`). Verified afterward against
>    `node_modules`: `libcrsqlite.so` and `libsqlite_vec.so` are **prebuilts for op-sqlite features
>    this app does not enable**. `client/package.json` declares `"op-sqlite": {"sqlcipher": true}` and
>    nothing else, so `op-sqlite/android/build.gradle:53-56` leaves `useCRSQLite`/`useSqliteVec` unset
>    and never defines `-DOP_SQLITE_USE_CRSQLITE` / `-DOP_SQLITE_USE_SQLITE_VEC`. The `.so` ship only
>    because they sit in a conventional `src/main/jniLibs` sourceSet AGP packages unconditionally.
>    `grep -rn "crsqlite|crsql|sqlite_vec|vec0|loadExtension" client/src` → zero hits. Drop them via
>    `packaging.jniLibs.excludes`: two fewer misaligned libs **and** a smaller APK.
>    **Floor after this plan = 5 of 16, not 3 of 16.**
>
> 3. **The reanimated 3.x-vs-4.x question the plans argue over is moot.** `libreanimated.so` and
>    `libworklets.so` are compiled from source in our own Gradle build
>    (`react-native-reanimated/android/src/main/cpp/{reanimated,worklets}/CMakeLists.txt`), so a
>    linker flag fixes them at the pinned version. Reanimated's release status — and the New
>    Architecture migration its 4.x line would force — is irrelevant to this lib.
>
> 4. **`libsecp256k1-jni` is unblocked by the RN bump itself.** Its pin comment
>    (`app/build.gradle:374-379`) says 0.16+ needs Kotlin 2.x metadata; RN 0.77's template moves the
>    project to Kotlin 2.0.21. That bump must also unwind
>    `configurations.all { resolutionStrategy { force "org.jetbrains.kotlin:kotlin-stdlib:1.9.24" } }`.
>
> ### Decision on what actually ships to users (departs from the body)
>
> The judge panel split 2-1: Plan B (RN 0.77.3) won feasibility (8) and goal-attainment (8); Plan A
> (no version bump) won blast-radius-to-live-identities decisively (**8.5 vs 4.5 vs 1.5**).
>
> **Shipping to the fleet in vc19: Track A + the 5-lib 16KB floor only.** The full RN 0.77.3 bump and
> the notifee replacement are prepared on `claude/rn-16kb` but do **NOT** go in the APKs users
> receive. A 6-major op-sqlite jump migrates the SQLCipher databases of 75 members whose identities
> have **no backup path and no signing-key rotation path** — if it goes wrong they are permanently
> locked out, and a corrective release cannot even be installed over the top. Against that, 16KB
> pages affect **zero shipping consumer devices** today (Pixel 8/9 developer opt-in only) and the app
> is sideloaded at targetSdk 34, exempt from Play's mandate. Shipping an untested notification
> rewrite in the same release would likewise risk users silently missing messages.
>
> ### A finding neither the plans nor the panel surfaced
>
> The shipped `libcrypto.so` reports `OpenSSL 1.1.1q  5 Jul 2022` (read from the vc18 APK's version
> banner) — the 1.1.1 branch reached **end of life 11 September 2023**. It arrives as
> `com.android.ndk.thirdparty:openssl:1.1.1q-beta-1`, pulled by op-sqlite only when `useSQLCipher`.
> Scope honestly: SQLCipher uses libcrypto for AES/HMAC/PBKDF2 only, the post-1.1.1q CVEs cluster in
> X.509/PEM/TLS parsing paths it never calls, and Arti uses rustls so there is no other consumer.
> **Unmaintained crypto, not a known-exploitable hole.** It is also the last blocker for a full
> 16-of-16, so it rides with the RN work.

2026-07-29 · planning pass · master @ `913470f9`

This document is the single source of truth for executing the six investigated items. It supersedes
ad hoc notes on each item. The body below is a prescription for an implementing agent (or the user)
to carry out, in the order given, with the stated verification commands as the only acceptable
evidence of "done."

---

## 1. Verdict table

| # | Item | Verdict | Fix warranted? | Urgency | Lands where |
|---|---|---|---|---|---|
| 1 | 16KB page alignment | PARTIAL — 16/23 (arti) and 16/21 (ctor) arm64 libs at p_align=0x1000; no shipping consumer device enforces 16KB pages yet (Pixel 8/9 dev-opt-in only); app is sideloaded, targetSdk 34, Play's mandate doesn't bind it | YES, as readiness work — not an outage | LOW (no live blast radius) but HIGH lead-time (RN bump is slow, staged, and gated separately) | **Track B**, `D:/b/rn`, `claude/rn-16kb` |
| 2 | Channel-link auto-join | CONFIRMED, and broader than first reported — both the external `stiq://channel/<id>` deep link AND in-body tapped invite cards publish a signed kind-9021 join request with zero confirmation | YES | HIGH (live privacy/consent gap, any tap on an untrusted link joins you to something) | **Track A**, `D:/w/sixfix`, `claude/six-fixes` |
| 3 | "Prod behind master" | REFUTED for relay + organizer (byte-identical to master). CONFIRMED, narrower: `/root/stiq-up.sh` on prod is pinned at b9fbd9f0 and missing b018a6ef's `resolve_token_domain_sep_default()` inheritance default + the later `--attach`/`--export-mirror-bundle` provisioning — a latent fleet-brick if re-run on prod without `STIQ_TOKEN_DOMAIN_SEP` explicitly set | YES, for the drift-detection stamp (Track A) and the eventual prod sync (user-gated) | HIGH latent risk (would flip token domain separation to 0 on a live 75-member community and break every drawn token) but zero *current* exposure (script isn't running unattended) | **Track A** (in-repo stamp) + **user-gated** (actual prod file sync/restart) |
| 4 | Screenshot ban | CONFIRMED — app-wide `FLAG_SECURE` from `2f73c985` (2026-07-27 23:33), `MainActivity.kt:52-57`; operator wants it gone | YES | MEDIUM (operator directive, not a security bug) | **Track A**, `D:/w/sixfix`, `claude/six-fixes` |
| 5 | notifee + RN wall | PARTIAL — notifee archived 2026-04-07 (9.1.8 = last release ever) confirmed; RN 0.76.5 is ~10 minors behind stable (0.86), not "one"; 0.77 is the 16KB gate, 0.82 makes New Architecture mandatory | YES, but the *design* (custom `StiqNotifications` Kotlin module) is RN-version-independent — bundling with the RN bump is a build-cycle economy decision, not a technical dependency | MEDIUM-LOW (notifee still works today; it just can never be patched again) | **Track B**, `D:/b/rn`, `claude/rn-16kb` |
| 6 | Relay limiter default-allow | PARTIAL — mechanism real (`categorize()` default → `catNone` → unlimited), but a membership allow-list runs BEFORE the limiter, so the exploitable set is only allow-listed-AND-uncategorized kinds — which does include kind-7 h-tagged reactions and NIP-29 group chat 9/11/12, a gap the code's own comments already admit (`relay.go:563`, `membership.go:300`) | YES | MEDIUM-HIGH (a live, if not yet exploited, unlimited-write hole on the community's primary chat surface) | **Track A**, `D:/w/sixfix`, `claude/six-fixes` |

---

## 2. Two tracks, justified

**Track A — `D:/w/sixfix` (branch `claude/six-fixes`, node_modules junctioned from main).**
Items 2, 4, 6, and item 3's in-repo half. Common shape: single-repo edits (client TS/TSX for #2,
native Kotlin for #4, Go for #6, a shell-script version stamp for #3), zero dependency version
bumps, zero NDK/Kotlin/Gradle-toolchain changes, and — critically — **none of them require a full
release APK build to prove correct** except #4's device smoke test, which is one debug + one release
Gradle build on the *existing* toolchain, not a new one. This is exactly the risk profile the
`sixfix` worktree exists for: junctioned `node_modules` is safe here because nothing in Track A adds,
removes, or upgrades an npm/Maven dependency.

**Track B — `D:/b/rn` (branch `claude/rn-16kb`, own real `node_modules`, `npm ci` already run — 963
pkgs, exit 0).**
Items 1 and 5, treated as one project. The reason they're one project: whatever native-module
solution replaces notifee must be re-verified against whichever RN version this repo ends up on —
building it once against 0.76.5 and again against 0.77.3/0.81.4 (if that bump proceeds) wastes a
full APK-build cycle on an 8GB box for no benefit. Bundling them on the SAME worktree means one set
of `assembleArtiDebug`/`assembleArtiRelease` checkpoints proves both changes at once. This is also
why `D:/b/rn` — not a fresh `D:/b/notif` as the standalone notifee plan suggested — is the correct
worktree for the notifee module in this plan: the orchestrator's instruction is to treat items 1 and
5 as one Track B project, and splitting them into two worktrees would reintroduce exactly the
duplicate-build-cycle cost this bundling exists to avoid. `node_modules` here is a REAL, independent
tree specifically because item 1's Track B work needs to run `npm install`/`npm uninstall` against
real dependency versions (a junctioned tree would corrupt the main checkout's `node_modules` for
every other worktree the moment a version changes).

---

## 3. Track A — ordered implementation, per item

**Standing rule for all of Track A: implementing agents run NO git commands at all — no `git add`,
`git commit`, `git status`, nothing. A past session had agents run a rogue `git reset` and lose work.
The orchestrator reviews each item's diff and creates exactly one commit per item after review.**
Work happens directly in the `D:/w/sixfix` working tree; leave the tree dirty between items for the
orchestrator's inspection rather than committing.

### 3.1 Item 2 — invite-confirm (gate `stiq://channel/<id>` behind an explicit Join/Cancel)

**Design.** One new `handleInviteLink(url)` function in `MainScreen.tsx` that both the in-body tap
path and the external/cold deep-link path route through, replacing every direct call into
`joinGroup`/`acceptInviteLink`. It reuses the EXISTING `joinReq` locked-preview dialog built for
`stiq:space:` embed tokens (`MainScreen.tsx:4743-4870`) rather than inventing a new UI surface.
Branches on shape: public channel coordinate (`CHANNEL_COORD_RE`, exported from `RefEmbed.tsx:223`)
→ open directly (nothing to confirm, viewing grants no privilege); already-a-member NIP-29 group →
open directly; anything else → open the confirmation dialog, which NEVER auto-joins regardless of
whether `onGetSpacePreview` hydrates, times out, or fails (the Join/Request/Accept button is a
separate, always-present, explicit tap target).

**Ordered steps:**
1. `client/src/feed/components/RefEmbed.tsx:223` — export the existing `CHANNEL_COORD_RE` regex
   (add `export` to its `const` declaration). No other change to this file.
2. `client/src/app/screens/MainScreen.tsx`:
   - Add imports: `parseInviteLink` from `../../channels/invite`, `CHANNEL_COORD_RE` from
     `../../feed/components/RefEmbed` (after line 97).
   - Props interface: delete `onAcceptInviteLink?: (url: string) => void;` (lines 542-543); add
     `pendingInviteLink?: string | null;` / `onPendingInviteLinkHandled?: () => void;` immediately
     after the existing `onPendingNavHandled?: () => void;` (after line 698).
   - Destructure: delete `onAcceptInviteLink,` (line 934); add `pendingInviteLink,
     onPendingInviteLinkHandled,` after the existing `pendingNav, onPendingNavHandled,` (after line
     994).
   - Insert the new `handleInviteLink` `useCallback` (full body specified in the invite-confirm
     spec) immediately after `openEmbedTarget`'s closing brace at line 1929 — branches: public
     channel coordinate → direct open; already-a-member group → direct open; else → `setJoinReq
     ({groupId: spaceId})` after `setJoinReqSent(false); setJoinNote('');
     embedPreviewSpaceRef.current?.(spaceId);`.
   - Rewire both in-body tap call sites, `onOpenInviteLink={onAcceptInviteLink}` →
     `onOpenInviteLink={handleInviteLink}`, at lines 2620 and 4382.
   - Add a new `useEffect` consuming `pendingInviteLink` (calls `handleInviteLink(url)` once, then
     `onPendingInviteLinkHandled?.()`) immediately after the existing `pendingNav` effect closes
     (after line 3226).
3. `client/src/app/AppShell.tsx` — delete `onAcceptInviteLink` from the props interface (lines
   342-343) and its pass-through at line 614; add `pendingInviteLink`/`onPendingInviteLinkHandled`
   to the props interface (after line 425) and pass-through (after lines 659-660), mirroring
   `pendingNav`/`onPendingNavHandled` exactly.
4. `client/App.tsx`:
   - New state after line 379: `const [pendingInviteLink, setPendingInviteLink] = useState<string |
     null>(null);`.
   - `handleDeepLink`'s `'channel'` branch (lines 537-542): replace the direct
     `runtimeRef.current?.acceptInviteLink(url)` call with `setPendingInviteLink(url);`. Keep
     `useCallback(..., [])` deps unchanged — `setPendingInviteLink` is a stable setter.
   - Pass `pendingInviteLink={pendingInviteLink}` /
     `onPendingInviteLinkHandled={() => setPendingInviteLink(null)}` into `<AppShell>` next to the
     existing `pendingNav`/`onPendingNavHandled` props (after lines 3900-3901).
   - Delete the old `onAcceptInviteLink={url => { void runtimeRef.current?.acceptInviteLink(url); }}`
     prop at line 4062.
5. `AppRuntime.acceptInviteLink` is left in place, unreferenced — do not delete it (out of scope;
   confirmed zero test coverage and, after this change, zero callers).
6. Append the 6 new tests specified in the invite-confirm spec to
   `client/src/app/screens/MainScreen.spaceEmbed.test.tsx` (after line 503), reusing that file's
   existing `baseProps`/`emptyFeed`/`visibleModalContaining` helpers verbatim — do not duplicate
   them. The load-bearing test is "a cold deep link to a non-member private group opens the join
   dialog, never an immediate join" — it must assert `onJoinGroup`/`onRequestToJoin` are NOT called
   until an explicit button tap, which is the direct proof that no kind-9021 publishes without
   confirmation.

**Exact files:** `client/src/feed/components/RefEmbed.tsx`, `client/src/app/screens/MainScreen.tsx`,
`client/src/app/AppShell.tsx`, `client/App.tsx`,
`client/src/app/screens/MainScreen.spaceEmbed.test.tsx`.

**Verify:**
```
cd D:/w/sixfix/client
npm run typecheck
npm test -- MainScreen.spaceEmbed.test.tsx MessageBody.test.tsx AppRuntime.e2e.test.ts inviteCrypto.test.ts
npm run lint
```
All four must be clean/green. Do not run this alongside a Gradle build (8GB box).

**Commit boundary:** one commit, e.g. `fix(client): gate stiq://channel/<id> behind explicit
Join/Cancel confirmation (invite-confirm)`. Orchestrator reviews the diff against §3.1 before
committing.

---

### 3.2 Item 4 — screenshot-unban (remove app-wide FLAG_SECURE, keep anti-tapjacking)

**Design.** `MainActivity.kt`'s `applyScreenGuards()` currently does two unrelated things: (a)
`FLAG_SECURE` (screenshot/recording/Recents-thumbnail block, operator wants removed) and (b)
`setHideOverlayWindows(true)` (anti-tapjacking, API 31+, operator did NOT ask to remove — keep it).
Split them: delete (a) entirely, rename the function to `applyOverlayGuard()`, keep (b) verbatim.
Delete `StiqScreenGuardModule.kt`/`StiqScreenGuardPackage.kt` outright (zero JS callers today,
confirmed by grep — every method on that module, including the tapjacking-adjacent
`setTapjackGuard`/`hasOverlayHiding`, is dead code introduced in the same commit as an escape hatch
around the FLAG_SECURE this task removes; keeping `setSecure(Boolean)` reachable from JS with no
caller is a footgun that could silently reintroduce the ban).

**Ordered steps:**
1. `client/android/app/src/main/java/com/stiq/client/MainActivity.kt` — replace lines 13-65 (doc
   comment + `applyScreenGuards()`) with the new `applyOverlayGuard()` (keeps only the
   `Build.VERSION.SDK_INT >= S` → `window.setHideOverlayWindows(true)` try/catch, drops the
   `FLAG_SECURE` block and its stale doc-comment justifications). Update the call site at line 21
   from `applyScreenGuards()` to `applyOverlayGuard()`. Remove the now-unused
   `import android.view.WindowManager` (line 5); keep `import android.os.Build` (still used).
2. Delete `client/android/app/src/main/java/com/stiq/client/StiqScreenGuardModule.kt` and
   `StiqScreenGuardPackage.kt`.
3. `client/android/app/src/main/java/com/stiq/client/MainApplication.kt` — delete line 43
   (`add(StiqScreenGuardPackage())`) from inside the `.apply { ... }` block; leave every other line
   untouched, in order.
4. `client/android/app/build.gradle` — bump `versionCode 18` → `19`, `versionName
   "2.5-moderation"` → `"2.6-screenshots"`; insert a new `// vc19 "2.6-screenshots": ...` history
   comment immediately after the existing vc18 block, per the file's established per-release
   annotation convention (exact text in the screenshot-unban spec).
5. Do not touch `proguard-rules.pro` (no keep rule names `ScreenGuard`; the generic
   `com.stiq.client.**Module`/`**Package` pattern already would have covered it, and deletion needs
   no rule at all), `targetSdkVersion`, signing, or `useLegacyPackaging`.
6. Optional, low-priority, only if spare scope: append a "reversed" note to
   `BEST_PRACTICES_GAP_AUDIT_2026-07-27.md:89` and the stale `StiqScreenGuardPackage` inventory row
   in `RN_NEWARCH_MIGRATION_PLAN_2026-07-27.md:101` — both private, dated snapshots; not required
   for correctness.

**Exact files:**
`client/android/app/src/main/java/com/stiq/client/MainActivity.kt`,
`client/android/app/src/main/java/com/stiq/client/StiqScreenGuardModule.kt` (delete),
`client/android/app/src/main/java/com/stiq/client/StiqScreenGuardPackage.kt` (delete),
`client/android/app/src/main/java/com/stiq/client/MainApplication.kt`,
`client/android/app/build.gradle`.

**Verify:**
```
cd D:/w/sixfix/client
npm run verify-deps
npm run typecheck && npm test && npm run lint    # no TS/JS touched; must stay green as a regression check
cd D:/w/sixfix/client/android
$env:JAVA_HOME = "<jdk17 path>"
./gradlew.bat assembleArtiDebug
```
Then, ONLY once the debug build is green and per §6's user-gated rule about fleet distribution NOT
applying here (this is a local device smoke test, not fleet push):
```
./gradlew.bat assembleArtiRelease     # copy src/arti/jniLibs .so files in first — untracked in git
adb install -r app\build\outputs\apk\arti\release\app-arti-arm64-v8a-release.apk
```
On-device: take a screenshot (must succeed, previously blacked-out), open Recents (must show real
last-visible content, not a placeholder), check `adb logcat | grep MainActivity` around launch for
no `setHideOverlayWindows failed` warning on an API 31+ device, confirm Settings → Apps → STIQ shows
version name `2.6-screenshots-arti`.

**Commit boundary:** one commit, e.g. `fix(client): remove app-wide FLAG_SECURE screenshot ban,
keep anti-tapjacking (vc19)`.

---

### 3.3 Item 6 — relay-limiter-default (fail-closed rate-limit categorization)

**Design.** `categorize()`'s default branch silently returns `catNone` (unlimited) for every
allow-listed kind it has no explicit `case` for. Add three new categories — `catReaction` (h-tagged
kind-7), `catGroupChat` (kinds 9/11/12), `catDefault` (fail-closed backstop for everything else) —
give every currently-unhandled allow-listed kind an explicit case, and flip BOTH `categorize()`'s
and `windowFor()`'s default branches to `catDefault` instead of unlimited. New `Limits` JSON fields
(`Reaction`, `GroupChat`, `Default`) MUST be pointer-typed in `limitsJSON` (mirroring the existing
`MailboxPerMin` pattern), not plain fields — a plain field would decode an old/live `stiq:limits`
event (prod's current one predates this change) as an explicit `{0,0,0}` = unlimited, silently
reopening the exact hole this fix closes the next time the organizer republishes limits.

**Ordered steps:**
1. `relay/internal/ratelimit/ratelimit.go`:
   - Insert `catReaction`, `catGroupChat`, `catDefault` into the `iota` block BETWEEN `catChannel`
     and `catDM` (load-bearing — these are per-user attributed categories and must land before the
     unattributed `catDM`/`catMailbox`/`catMailboxResponse` block the counter array size depends
     on).
   - Update all three `[catChannel + 1]int` sites (line ~125's `days` field type, and allocation
     sites ~280/~298) to `[catDefault + 1]int`.
   - In `categorize()` (lines 520-574): add `case 7: return catReaction` (only reached for h-tagged
     kind-7 — untagged blind votes are exempted upstream by `isBlindPost`/`isAttributedSpaceContent`
     and never reach this switch, per `ratelimit.go:234-236,576-608`); `case 9, 11, 12: return
     catGroupChat`; `case 1222: return catPost` / `case 1244: return catComment` (voice
     message/comment, dormant today since `AllowVoice` defaults false); `case 0, 10000, 10003,
     10009, 30023, 30078, 30079, 30311, 30351, 40, 41, 1018, 1068, 1986: return catDefault`; `case
     1987, 30500: return catDefault` (draft access request/delivery — also add to
     `config.DefaultAllowedKinds`, see step 3); `case 39000...39005: return catDefault` (relay-
     managed group state, unreachable via `GroupGuard` today but wanted explicit as defense-in-
     depth). Leave the existing `case 31925: return catNone` untouched. Change the switch's
     `default:` from `return catNone` to `return catDefault`.
   - In `windowFor()` (lines 492-503): add `case catReaction: return l.Reaction`, `case
     catGroupChat: return l.GroupChat`, `case catDefault: return l.Default`, and change its
     `default:` to `return l.Default` too (second layer of the fail-closed fix).
   - In `name()` (lines 505-516): add `catReaction`→`"reaction"`, `catGroupChat`→`"group message"`,
     `catDefault`→`"event"`.
2. `relay/internal/policy/organizer.go`:
   - `Limits` struct: add `Reaction`, `GroupChat`, `Default` (all `Window`).
   - `DefaultLimits`: `Reaction: {500, 2500, 7500}`, `GroupChat: {300, 1500, 4500}`, `Default: {50,
     250, 750}` — reasoning for each ratio is in the relay-limiter-default spec (Reaction ≈25×
     Posts.Daily since a reaction is the cheapest possible write; GroupChat ≈3× Comments.Daily since
     it's a group's PRIMARY communication surface, not an occasional comment; Default = same
     cadence as Channel).
   - `limitsJSON` struct: `Reaction`, `GroupChat`, `Default` as `*windowJSON` (pointer, NOT plain —
     this is the load-bearing safety detail). `toLimits()`: default to `DefaultLimits.Reaction` /
     `.GroupChat` / `.Default` when nil, override only when the pointer is non-nil (exact code in
     the spec).
3. `relay/internal/config/config.go` — add kinds `1987, 30500` to `DefaultAllowedKinds` (they are
   live on prod's hand-edited explicit `allowed_kinds` today but absent from this repo constant —
   bring the source of truth in line with what prod already admits).
4. Add all 15 tests specified in the relay-limiter-default spec to
   `relay/internal/ratelimit/ratelimit_test.go` (categorization correctness, the two fail-closed
   pinning tests, the reaction-ceiling-above-channel-window test, the blind/attributed carve-out
   regression pair) and `relay/internal/policy/organizer_test.go` (the two `limitsJSON` pointer-
   fallback tests — #14 is the direct regression test for prod's exact live payload shape).
5. Recommended, not required for correctness (§4 of the spec proves the relay side is safe with or
   without this): also add `reaction`/`group_chat`/`default` keys to
   `issuer/organizer-server.mjs`'s `DEFAULT_LIMITS` and `D:\stiq\issuer\limits.json`, so the two
   services agree on wire shape once the dashboard exposes the new tiers. Flag as follow-up if time-
   boxed out.

**Exact files:** `relay/internal/ratelimit/ratelimit.go`,
`relay/internal/ratelimit/ratelimit_test.go`, `relay/internal/policy/organizer.go`,
`relay/internal/policy/organizer_test.go`, `relay/internal/config/config.go`, (recommended)
`issuer/organizer-server.mjs`, `issuer/limits.json`.

**Verify:**
```
$env:TMP='D:/tmp'; $env:TEMP='D:/tmp'
D:/tools/go/bin/go.exe test ./internal/ratelimit/... -run '.' -v
D:/tools/go/bin/go.exe test ./internal/policy/... -run 'TestLimitsJSON' -v
D:/tools/go/bin/go.exe build ./...
D:/tools/go/bin/go.exe vet ./...
```
(from `D:/w/sixfix/relay`). Do not run alongside a jest suite (8GB box). `go` is NOT on PATH — always
use the full `D:/tools/go/bin/go.exe` path; TMP/TEMP must point at a `D:` path or badger's vlog
preallocation fails against a small system temp drive.

**Commit boundary:** one commit, e.g. `fix(relay): fail-closed rate-limit categorization for
reactions, group chat, and every other allow-listed kind (catDefault)`.

**Deploy note (user-gated, see §6):** this fix requires a relay binary restart on the live 75-member
community. In-memory per-user counters reset on restart, so no one is retroactively over-limit.
Before flipping in prod, spot-check historical per-pubkey daily counts of h-tagged kind-7 and kind
9/11/12 events against the proposed 500/day and 300/day ceilings (§7 of the spec) — not done in this
read-only pass.

---

### 3.4 Item 3 — stiq-up.sh drift stamp (Track A half) + prod sync (user-gated half)

**Design.** The actual fix (`resolve_token_domain_sep_default()` + the inheritance-based
`STIQ_TOKEN_DOMAIN_SEP` default + `--attach`/`--export-mirror-bundle` provisioning) already landed
on master at commit `b018a6ef` per project memory — **this is not a code gap in the repo**, it is a
**deployment gap**: prod's `/root/stiq-up.sh` is a stale copy pinned at `b9fbd9f0`. Track A's job is
therefore NOT to re-fix logic that's already fixed — it's to (a) confirm the repo's
`deploy/stiq-up.sh` genuinely has the fix (read-only re-verification, not an edit), and (b) close the
*next* version of this exact gap by making drift detectable without an SSH diff.

**Ordered steps:**
1. **Read-only verification** (no edit yet): `git log --oneline -- deploy/stiq-up.sh` and `git show
   b018a6ef -- deploy/stiq-up.sh` against the current `D:/stiq` checkout, to confirm
   `resolve_token_domain_sep_default()` and the `--attach`/`--export-mirror-bundle` blocks are
   present in the CURRENT file on master. If this does NOT check out (memory is stale), stop and
   escalate — the rest of this section assumes it does.
2. **In-repo fix (Track A, low risk):** add a version/commit self-report to the top of
   `deploy/stiq-up.sh` — e.g. a comment block plus an early `echo "stiq-up.sh @ $(git -C
   $(dirname "$0") rev-parse --short HEAD 2>/dev/null || echo unknown)"` (or a baked-in constant
   updated by a pre-commit convention if the deploy target has no `.git` directory available at
   runtime — confirm which is true on prod before choosing the mechanism) — so a future `ssh ... cat
   /root/stiq-up.sh | head` or a `--version`-style flag makes drift visible without a full diff.
   Also add an explicit runtime guard: if `STIQ_TOKEN_DOMAIN_SEP` is unset AND the script cannot
   detect an existing deployed value to inherit from, FAIL LOUD (non-zero exit with a clear message)
   rather than silently defaulting to `0` — this converts the "flat-0 default" failure mode from
   silent-and-catastrophic to loud-and-safe, independent of whether prod's copy is ever manually
   updated. This is the single most valuable low-risk addition here.
3. Do not attempt to SSH into prod, diff, or overwrite `/root/stiq-up.sh` from this track — that is
   user-gated (§6).

**Exact files:** `deploy/stiq-up.sh`.

**Verify:**
```
cd D:/w/sixfix
bash -n deploy/stiq-up.sh          # syntax check only — no execution
grep -n "resolve_token_domain_sep_default\|STIQ_TOKEN_DOMAIN_SEP" deploy/stiq-up.sh
```
No jest/go/gradle involvement — this is a shell-script-only change.

**Commit boundary:** one commit, e.g. `fix(deploy): make stiq-up.sh's commit + domain-sep default
loudly self-reporting`.

**The actual prod sync is enumerated in §6 (user-gated) with its own pre-flight hash-compare step.**

---

## 4. Track B — the RN/16KB/notifee project

### 4.1 Winning strategy and why

Three independent judging panels scored the three candidate 16KB strategies (Plan A: zero-bump
linker-flag floor; Plan B: staged RN 0.76.5→0.77.3; Plan C: RN 0.76.5→0.81.4 old-arch-ceiling). Two
of three panels — grading strictly on "will this build and run correctly on the target hardware,
verified against real artifacts" — picked **Plan B** as the winner: its load-bearing version pairing
(RN 0.77.3 → ndkVersion 27.1.12297006, kotlinVersion 2.0.21) was independently confirmed EXACT
against the real react-native-community template, and 13 of its 16 claimed-fixed libraries were
independently re-verified by downloading the real Maven/npm artifacts and re-running the ELF
`PT_LOAD p_align` scan, not merely asserted. Plan C reaches for the same coverage with roughly 3×
the version-jump surface (React 19, Kotlin 2.1.20/K2 across ~46 native files, a second Gradle-wrapper
bump) for no meaningfully larger fix coverage, and its own `reaches_goal` field was left blank — an
honesty signal, but also an incompleteness one.

The **third panel**, grading on blast radius to a live, unrecoverable 75-member community rather
than build feasibility, picked **Plan A** — correctly noting that both Plan B and Plan C stake the
SAME irreversible ingredient (a 6-major `op-sqlite` jump touching the exact SQLCipher-backed DB layer
that holds unrecoverable member identities, with the plan's own risk section admitting "not detailed
here beyond must be green") against a community with no identity-backup feature yet — the same
missing dependency this repo's memory log already flags as the reason a signing-key change is out of
scope.

**This plan's synthesis reconciles both: land Plan A NOW, as Track B's Phase 0, unconditionally, and
treat Plan B (with Plan A's and Plan C's grafts folded in) as a SEPARATELY GATED Phase 1 that this
plan does NOT authorize starting yet** (see §4.4's GO/NO-GO). This is not a compromise for its own
sake — Plan A's own worktree note explicitly frames itself as "not the RN-bump workstream," and
running it first, alone, is strictly information-gaining: it proves the linker-flag mechanism, the
ELF-verification tooling, and the negative-control discipline all work on THIS repo's real build
output before any larger, harder-to-attribute failure gets layered on top in Phase 1.

### 4.2 Phase 0 — Plan A's linker-flag floor (authorized to execute now)

**Design.** Classify all 16 misaligned libs as FROM-SOURCE (this project's own CMake build compiles
them — `libreanimated.so`, `libworklets.so`, `libop-sqlite.so`) or PREBUILT (shipped inside a
third-party AAR/npm package — the other 13, out of reach of any linker flag). Add ONE new
`subprojects { }` block to `client/android/build.gradle`, immediately after the existing
`allprojects { repositories {...} }` block (lines 73-82), that injects
`-DCMAKE_SHARED_LINKER_FLAGS=-Wl,-z,max-page-size=16384` into `:react-native-reanimated`'s and
`:op-engineering_op-sqlite`'s `externalNativeBuild.cmake.arguments()` via `afterEvaluate`. No
version bump, no NDK/Kotlin/AGP change, no `useLegacyPackaging` change, no `targetSdkVersion` change.

**Ordered steps (full detail in Plan A's own doc, condensed here):**
1. `cd D:/b/rn/client/android` (this repo's build.gradle edit is version-bump-agnostic — landing it
   on the `rn-16kb` branch per §2's bundling rationale, even though Plan A's own doc names
   `D:/w/sixfix`; the orchestrator's explicit Track assignment for item 1 governs here).
2. Re-derive the two Gradle subproject names live (`./gradlew.bat projects`, grep for
   `react-native-reanimated` and `op-engineering_op-sqlite`) before trusting the hardcoded list — if
   autolinking produced different names, update the list in the same edit; do not guess twice.
3. Edit `client/android/build.gradle`: append the `subprojects { }` block (exact code in Plan A's
   doc) directly after the existing `allprojects { }` block. Do not touch the TOR-NATIVE-1 tripwire
   (lines 24-69).
4. Add one doc paragraph to `client/CLAUDE.md` (same style as the existing R8-keeps/MAX_PATH notes)
   stating the injection mechanism and its failure mode (silent `logger.warn`, not a build failure,
   if the subproject name list goes stale).
5. `npm run verify-deps` — must exit 0 (standing precondition for any build in this repo).
6. `./gradlew.bat assembleCtorRelease` — watch the build log for TWO `STIQ 16KB: injected linker
   flag into ...` lines; their absence means step 2 must be redone before proceeding.
7. Cheap pre-check: grep the generated `CMakeCache.txt` for both modules'
   `.cxx` dirs for `CMAKE_SHARED_LINKER_FLAGS` containing the injected flag.
8. Authoritative check: extract the built APK, run the NDK's own `llvm-readelf -lW` against
   `libreanimated.so`, `libworklets.so`, `libop-sqlite.so` — every `LOAD` segment's `Align` column
   must read `0x4000` or greater for all three.
9. Negative control (do not skip): run the same check against `libreactnative.so`, `libhermes.so`,
   `libjsi.so` — these MUST still read `0x1000`. If any unexpectedly reads `0x4000`, the audit tooling
   itself is suspect, not just this build.
10. Only after 8/9 pass: `adb install -r ...`, smoke-test app launch/Tor connect/post/DB read-write
    on a real device.
11. Repeat the ELF check for `assembleArtiRelease` too (copy `src/arti/jniLibs` `.so`s in first) —
    reanimated/op-sqlite are flavor-agnostic `src/main` deps, so arti's live users need the same
    coverage ctor gets; Plan A's own doc verifies ctor only, which is a gap this plan closes.

**Exact files:** `client/android/build.gradle`, `client/CLAUDE.md`.

**Verify:** commands 5-11 above, run from `D:/b/rn/client` / `D:/b/rn/client/android`. This is the
ONE full-build item in this entire plan that is authorized to execute without further sign-off,
given its near-zero blast radius (single additive Gradle block, zero dependency version changes,
trivially revertible).

**Commit boundary:** one commit on `claude/rn-16kb`, e.g. `fix(client): 16KB linker-flag floor for
reanimated/worklets/op-sqlite (3/16 libs, no RN bump)`. Commit message must state plainly it fixes
only 3 of 16 — per Plan A's own "what this deliberately does NOT do" section, so nobody later reads
a partial-fix commit as "16KB solved."

### 4.3 Phase 1 — the full RN 0.77.3 bump + notifee replacement (NOT authorized yet, staged here for when it is)

If and when the user authorizes proceeding (see §4.4), execute Plan B's own phase ladder, with the
following grafts folded in per the judging panels' consensus recommendations:

- **From Plan C:** run Plan C's Phase 0 (isolated `arti-ffi`/NDK-only rebuild, standalone, BEFORE
  any Gradle/JS edit) as Plan B's actual first step, not concurrent with the `package.json` edit —
  cheap, fast, isolates the one part of this repo (hand-rolled clang/AR/RANLIB env wiring for a
  Windows host with no `cargo-ndk`) most likely to break silently deep inside a later full
  `assembleArtiRelease`.
- **From Plan C:** treat the reanimated 16KB fix as an OPEN QUESTION, not settled — GitHub issue
  #8537 (filed against reanimated 3.18.0, newer than the version some sources credit with fixing it)
  reports `libreanimated.so`/`libworklets.so` still 4KB-aligned; budget for them staying BAD4K as the
  EXPECTED outcome of the 0.77.3 bump, with the fallback below as the default plan, not a surprise.
- **From Plan A:** adopt Plan A's exact linker-flag-injection mechanism (already landed in Phase 0)
  as the PRIMARY fallback — not merely a footnote — if Phase 1's own ELF check comes back BAD4K for
  reanimated/worklets/op-sqlite: add the equivalent `target_link_options(... -Wl,-z,max-page-
  size=16384 -Wl,-z,common-page-size=16384)` hunk via a regenerated `patch-package` patch against
  whatever version lands.
- **From Plan C:** isolate each dependency bump behind its own build checkpoint — RN core alone →
  typecheck/build gate → THEN op-sqlite alone → gate → THEN reanimated alone → gate — rather than
  Plan B's original bundling of all three into adjacent phases. On an 8GB box this is the difference
  between attributing a failure to the right dependency and re-running a full release build blind.
- **From Plan C:** add an explicit Node.js floor check as the actual first command (RN 0.77.x needs
  a newer Node than this repo's `engines>=18` floor) — Plan B's own table doesn't mention this at
  all.
- **Per Plan A's own audit:** fold its FROM-SOURCE/PREBUILT classification table wholesale into
  Phase 1's own tracking doc as a pre-build sanity cross-reference against Plan B's per-lib
  predictions.

**Notifee replacement, bundled into this same phase per §2's rationale:** build the custom
`StiqNotifications` Kotlin module (`ReactContextBaseJavaModule` + `ReactPackage`, mirroring
`StiqSchnorrModule`/`StiqSchnorrPackage`'s existing two-file shape, registered in
`MainApplication.kt`) rather than `react-native-notify-kit` (disqualified — TurboModules-only, no
Bridge/old-arch support, and this app stays old-arch through the planned bump) or `expo-notifications`
(viable but drags the entire Expo module/config-plugin stack into a bare app that deliberately
minimizes third-party trust surface). Covers 8 JS-facing functions
(`createChannel`/`displayNotification`/`scheduleTrigger`/`cancelTrigger`/
`getInitialNotificationData` + tap-routing) plus one net-new piece notifee provided invisibly:
exact-alarm reminders surviving a device reboot, via a new `StiqBootReceiver` re-arming persisted
reminders through the existing `HeadlessJsTaskService`/`StiqSyncService` path (`AlarmManager` alarms
do not survive reboot; do not ship this migration without closing that gap — it is a manual,
device-only verification, not something CI can prove). iOS (`client/ios/`) is explicitly scoped OUT
— it has no signed distribution path today (CI builds with `CODE_SIGNING_ALLOWED=NO`) — flagged to
the user as a follow-up decision, not silently dropped; `App.tsx`'s iOS permission-request call site
becomes a disclosed no-op with a comment explaining why. Because the module design is RN-version-
independent (plain bridge `NativeModule`, works identically old or new arch), it can be validated on
top of whichever RN version Phase 1 lands on without its own separate risk axis.

Full phase-by-phase detail (package.json diffs, exact Kotlin file list, AndroidManifest additions,
jest mock removal, the 22-file dead-mock cleanup, rollback plan) is in the two source specs (Plan B's
own doc and the notifee-replacement plan) and is not re-transcribed here — this section exists to
record the SEQUENCING and GRAFT decisions an executing agent must follow, not to duplicate ~40KB of
already-written implementation detail.

**Verify (once authorized):** Plan B's own verification ladder — `npm run typecheck && npm test &&
npm run lint` (isolated, never concurrent with a Gradle build), `assembleArtiDebug` checkpoint after
EACH isolated dependency bump, `assembleArtiRelease`/`assembleCtorRelease` for the final release
build, `apkalign.py` (already in the scratchpad from the prior investigation) against both release
APKs, negative control against libs expected to stay unchanged, then a full device smoke pass
including the reboot test for reminders.

### 4.4 Residual risk + GO/NO-GO

**Residual risk after Phase 0 alone (authorized now):** 13 of 16 libs remain 4KB-aligned —
`libc++_shared`, `libcrsqlite`, `libcrypto`, `libfbjni`, `libhermes`, `libhermestooling`,
`libimagepipeline`, `libjsi`, `libnative-filters`, `libnative-imagetranscoder`, `libreactnative`,
`libsecp256k1-jni`, `libsqlite_vec`. Every one requires an upstream version bump this project cannot
achieve with a linker flag: `react-android`/`hermes-android` → 0.77.3 (for the first 6), Fresco →
3.4.0 (imagepipeline/native-filters/native-imagetranscoder), the NDK openssl thirdparty AAR →
`ronickg:openssl:3.3.2-1` (libcrypto), `secp256k1-kmp-jni-android` → 0.19.0+ (libsecp256k1-jni),
op-sqlite → 17.1.3 (libsqlite_vec; `libcrsqlite` has NO published fix anywhere as of 2026-07-29 and
would need to be excluded from the APK via `packagingOptions.jniLibs.excludes`, contingent on
confirming op-sqlite's native init path doesn't unconditionally `dlopen` it — not yet verified
against the actual `bridge.cpp`).

**GO/NO-GO recommendation:**
- **GO now** on Phase 0 (Plan A's floor) — near-zero blast radius, zero dependency version changes,
  trivially revertible, and independently valuable even if Phase 1 never happens.
- **NO-GO, prepare only** on Phase 1 (the full RN 0.77.3 bump + notifee module) as of this plan.
  Reasoning: this repo currently has no identity-backup feature (the same gap already blocking the
  signing-key change elsewhere in the memory log), and Phase 1's single riskiest ingredient — a
  6-major `op-sqlite` version jump touching the SQLCipher-backed per-slot DBs that ARE the 75
  members' unrecoverable identities — was flagged as inadequately de-risked by the one panel that
  graded specifically on blast-radius-to-live-data rather than build feasibility. That panel's
  objection was not answered by either winning plan; it was only graded lower by the other two
  panels because they were scoring a different question. Recommend the user make an explicit,
  informed decision to accept this risk (or to build identity-backup first) before Phase 1 executes,
  rather than defaulting to "the panel majority said B, so start building." This document stages
  Phase 1's grafts and sequencing so that decision, whenever made, does not require re-deriving the
  plan from scratch.

---

## 5. User-gated — do NOT do autonomously

The following require explicit user action or explicit user sign-off before an agent touches them,
regardless of which track they nominally belong to:

- **Any SSH into `root@43.98.175.213`** (prod), including the read-only pre-flight hash-compare of
  `/root/stiq-up.sh` against git before overwriting it (per project memory: "hash-compare prod files
  vs git before overwriting").
- **Overwriting `/root/stiq-up.sh` on prod** with the repo's current version (item 3's actual sync)
  — even though the repo-side fix already exists at b018a6ef, deploying it is a prod write.
- **Running `stiq-up.sh` on prod at all**, with or without this plan's changes, unless
  `STIQ_TOKEN_DOMAIN_SEP` is explicitly confirmed set (or the loud-fail guard from §3.4 step 2 is
  confirmed present and tested) — re-running the stale script un-set is the exact latent fleet-brick
  item 3 identified.
- **Restarting `stiq-relay`/`stiq-organizer` systemd services** to deploy item 6's rate-limiter fix.
  Restart is required (Go binary, not hot-reloadable) and briefly drops live WebSocket connections
  on the 75-member community — schedule and confirm with the user first.
- **Publishing an updated `stiq:limits` event** with prod-scale numbers (§3.3's deploy note) —
  content-affecting live policy change.
- **The content-encryption flip** (referenced in project memory, unrelated to these six items but
  flagged as a standing user-gated action never to be done autonomously).
- **Any domain-separation flip** (`STIQ_TOKEN_DOMAIN_SEP`) on a live community — per project memory,
  "never auto-flip domain-sep on a live community."
- **The signing-key change** — explicitly out of scope for this entire plan and blocked on an
  identity-backup feature that does not exist yet (see §6 below). No item in this plan touches
  signing.
- **Fleet APK distribution** — building a release APK (item 4's screenshot fix, or any future Phase 0/
  Phase 1 Track B artifact) is fine to verify locally; PUSHING it to the 75-member fleet is a
  separate, explicit user decision every time, per the existing "vc18 built, fleet distribution is
  all that's left" pattern already in project memory.
- **`git push` of the private repo** — the agent shell often cannot authenticate for this; ask the
  user to run `! git push`, per `CLAUDE.md`.
- **Any `master` merge** — all six items land on their respective `claude/*` branches; merging to
  `master` is the orchestrator's/user's call, not an autonomous agent action.
- **The public mirror export/push** (`scripts/export-public.ps1`, then committing/pushing
  `D:/stiq-public`) — only after a master merge, and only as its own deliberate step per
  `CLAUDE.md`'s "Publishing a change" section.

---

## 6. Sequencing — hard ordering constraints

1. **Track A items are mutually independent** and may execute in any order; recommend running item 6
   (relay limiter, highest live-risk gap) and item 2 (invite-confirm, highest live-consent gap)
   first, item 4 (screenshot, operator preference not a security bug) and item 3 (drift stamp, purely
   preventive) after.
2. **Within Track B, Phase 0 must complete and pass its full verification ladder (§4.2, steps 5-11)
   before Phase 1 is even considered**, per the GO/NO-GO in §4.4 — Phase 1 is not authorized
   regardless.
3. **Identity backup must precede any signing-key change.** This plan does not touch signing, but
   Phase 1 of Track B (if later authorized) increases the practical urgency of identity backup, since
   a botched `op-sqlite` migration is the closest thing to a "why do I suddenly need my identity
   restored" event this plan could cause. Treat identity-backup-before-signing-key-change as a
   standing precondition independent of this plan, restated here because Track B's residual risk
   makes it newly relevant.
4. **Never build and run tests concurrently; never run two full jest suites at once; never run a Go
   test suite and a jest suite at once** — 8GB box constraint, applies across both tracks
   simultaneously if an orchestrator is tempted to parallelize Track A and Track B work sessions.
5. **Public mirror export (`scripts/export-public.ps1`) only runs after a master merge**, and only
   for the four docs (`PLAN.md`, `BUILDING.md`, `WHITELABEL.md`, `client/CLAUDE.md`) plus tracked
   source — this document (`PLAN_SIX_FIXES_2026-07-29.md`) is a private top-level doc and is denied
   from the export by the existing denylist; no action needed to keep it private.
6. **Deploy ordering for item 3 specifically:** repo-side stamp/guard (Track A, safe to land
   immediately) → user decides when to sync prod's copy (user-gated) → if/when synced, confirm the
   loud-fail guard actually fires in a dry run before trusting it in the field.
7. **Deploy ordering for item 6 specifically:** land + test the Go code change (Track A) → user
   schedules the relay restart (user-gated) → optionally, separately and later, republish
   prod-scale `stiq:limits` numbers (user-gated, no second restart needed — hot-reload path already
   exists).

---

## 7. Verification ladder — the whole plan, exact commands

**Track A (all items), from `D:/w/sixfix`:**
```
cd D:/w/sixfix/client
npm run verify-deps
npm run typecheck
npm test -- MainScreen.spaceEmbed.test.tsx MessageBody.test.tsx AppRuntime.e2e.test.ts inviteCrypto.test.ts
npm run lint
```
```
cd D:/w/sixfix/client/android
$env:JAVA_HOME = "<jdk17 path>"
./gradlew.bat assembleArtiDebug          # item 4 smoke build only
```
```
$env:TMP='D:/tmp'; $env:TEMP='D:/tmp'
cd D:/w/sixfix/relay
D:/tools/go/bin/go.exe test ./internal/ratelimit/... -run '.' -v
D:/tools/go/bin/go.exe test ./internal/policy/... -run 'TestLimitsJSON' -v
D:/tools/go/bin/go.exe build ./...
D:/tools/go/bin/go.exe vet ./...
```
```
bash -n D:/w/sixfix/deploy/stiq-up.sh
```
Never run the `npm test`/`npm run typecheck` block and the `go test` block, or either of them and a
Gradle build, in the same window — pick one at a time (8GB box).

**Track B Phase 0, from `D:/b/rn`:**
```
cd D:/b/rn/client
npm run verify-deps
cd D:/b/rn/client/android
$env:JAVA_HOME = "<jdk17 path>"
./gradlew.bat projects | Select-String "react-native-reanimated|op-engineering_op-sqlite"
./gradlew.bat assembleCtorRelease
Get-ChildItem -Recurse -Filter CMakeCache.txt D:\b\rn\client\node_modules\react-native-reanimated\android\.cxx | Select-String "CMAKE_SHARED_LINKER_FLAGS"
Get-ChildItem -Recurse -Filter CMakeCache.txt D:\b\rn\client\node_modules\@op-engineering\op-sqlite\android\.cxx | Select-String "CMAKE_SHARED_LINKER_FLAGS"
```
```
$ndkReadelf = "D:\Programs\ndk\26.1.10909125\toolchains\llvm\prebuilt\windows-x86_64\bin\llvm-readelf.exe"
Expand-Archive -Path app\build\outputs\apk\ctor\release\app-ctor-arm64-v8a-release.apk -DestinationPath "$env:TEMP\stiq-apk-check" -Force
foreach ($lib in "libreanimated.so","libworklets.so","libop-sqlite.so") {
    & $ndkReadelf -lW "$env:TEMP\stiq-apk-check\lib\arm64-v8a\$lib" | Select-String "LOAD"
}
foreach ($lib in "libreactnative.so","libhermes.so","libjsi.so") {     # negative control — must stay 0x1000
    & $ndkReadelf -lW "$env:TEMP\stiq-apk-check\lib\arm64-v8a\$lib" | Select-String "LOAD"
}
```
Repeat for `assembleArtiRelease` (copy `src/arti/jniLibs` `.so`s in first). Install and manually
smoke-test on a real device before considering Phase 0 done.

**Track B Phase 1 — not authorized; when it is, use Plan B's own verification ladder (§4.3) in full,
including the per-dependency isolated build checkpoints and the reboot test for the notifee
replacement's reminder scheduling.**

**End-to-end gate before ANY commit is made by the orchestrator:** re-read the diff for the item
against this document's §3/§4 description of it; confirm the implementing agent ran no `git`
commands; confirm the stated verification commands were actually run and their output pasted/shown,
not merely claimed.
