# HANDOFF — Updates-tab overhaul (2026-07-23)

Working-state record so nothing is lost on compaction. If you're resuming: read this top-to-bottom, then jump to **§8 Next steps**.

---

## 0. One-line status

All **7 requested Updates-tab changes are implemented, tested green, and committed** on a worktree branch. **NOT merged, NOT pushed. APK NOT built** — the user asked to build the APK *"when I tell you"*, so **hold the build until they say go**.

---

## 1. Where everything is

| Thing | Value |
|---|---|
| Worktree dir | `D:\w\upd` (short path — MAX_PATH headroom for the Android build) |
| Branch | `claude/updates-tab-overhaul` |
| Branch HEAD | `628d1a8` |
| Branched off master | `994c57f` (master is 1 commit ahead of `origin/master` — push pending credential re-auth, per memory `stiq-tab-nav-swipe-back-contract`) |
| `node_modules` | **junctioned** from `D:\stiq\client\node_modules` → `D:\w\upd\client\node_modules`. NEVER `npm install`/`ci`/`dedupe` in the worktree (the @noble/hashes trap). |
| Plan doc | `docs/superpowers/plans/2026-07-23-updates-tab-overhaul.md` (in the worktree) |
| Memory | `C:\Users\husam\.claude\projects\D--stiq\memory\stiq-updates-tab-overhaul.md` (+ pointer in `MEMORY.md`) |
| Main checkout (master) | `D:\stiq` |

**Commits on the branch (8):**
```
628d1a8 feat(organizer): author the Updates welcome message (dur + versioned)
5f2286c feat(updates): un-clip reopen, letter in app font, live pick unread bubble
b846931 feat(updates): wire first-entry, communityCid, live pick unread + space nudges
81ec40f feat(updates): welcome window + pick unread in resolveLogPage
02c8984 feat(updates): parse organizer welcome block (client)
2c4da37 feat(updates): unread floor + first-entry nudge (spaceBadge)
63fc789 feat(updates): per-community first-entry signal (communityEntry)
25b50e5 docs(updates): implementation plan for the Updates-tab overhaul
```
Working tree is clean (verify: `git -C D:/w/upd status --short`).

---

## 2. The 7 points → exactly what changed

**Backbone:** new `client/src/app/communityEntry.ts` — a per-(account slot, community cid) `firstEnteredAt` (unix secs). `firstEnteredAt()`, `wasFirstEntry()`, `recordEntry(now)`, `setCommunityEntrySlot(slot,cid)`, `ensureCommunityEntryLoaded()`. **`recordEntry` is called ONLY in `AppRuntime.enroll()`** (the join / add-mode moment, after `loadWorkspaceState()`), never on cold start or switch. → existing members read `0` = every first-run behavior is a no-op (zero upgrade disruption). Eager-loaded in `loadWorkspaceState` via `setCommunityEntrySlot(slotId, cid)` right after the dockPrefs block.

1. **First launch → Updates (per community).** `MainScreen` initial tab = `wasFirstEntry() ? 'log' : dockDefaultTab()`. Because MainScreen persists across community switches, a `communityCid`-change effect (`firstEntryCidRef`) re-fires the redirect for an add-mode join reached from inside the app. `AppSnapshot.communityCid` was added (AppRuntime → App.tsx → AppShell → MainScreen).

2. **Live unread bubbles on Updates channels.** `AppRuntime.getLogPage()` passes `unreadOf(ref,type)` (uses `readState.spaceBadge` + the floor) → `resolveLogPage` bakes `LogPickRow.unread` → `LogScreen.PickCard` renders the **app's standard unread pill** (`s.pickUnread`/`pickUnreadText`, accent fill) at the row's right edge, matching the Spaces list (intentional consistency, not a bespoke badge).

3. **Reopen a tucked section on a new message.** Already worked (version-keyed dismissal). Preserved; welcome and note carry **distinct versions** so the welcome→letter hand-off also auto-reopens. Covered by tests, no runtime change needed beyond the version distinctness.

4. **"reopen" clipped mid-p.** `LogScreen.CollapsedNoteStrip` — the word + chevron are now nested in one `<Text style={s.noteStripReopen} numberOfLines={1}>` with a child `<Text style={s.noteStripReopenChevron}>`, `flexShrink:0` on the style. (The tuck/rules toggles used this idiom and never clipped; the reopen strip inlined `⌄` in a template string and clipped on Android.)

5. **Letter in the app font.** Dropped `fontFamily: fonts.serif` from `noteTitle`, `noteBody`, `noteSignature`, `rulesBody` in `LogScreen`. Warmth kept via the generous body line-height + the italic signature. `fonts` import removed (was unused after). The "Stiq." wordmark elsewhere is untouched (still serif).

6. **Welcome message (end-to-end, per-user countdown).**
   - Client parse: `organizerConfig.ts` → `LogPageWelcome {version,title?,subline?,body,signature?,gradient?,durSecs}` on `LogPageDoc.welcome`, from wire `{ver,t,s,b,sig,g,dur}`. Version folds a **`w`-prefixed** content hash (`welcomeVersionOf`) so it never collides with a note (`n`) version.
   - Client resolve: `logPage.ts resolveLogPage` shows the welcome while `nowSec < firstEnteredAt + welcome.durSecs` (tracked members only, `firstEnteredAt>0`), else the latest note; welcome is a fallback-with-no-note only for tracked members. The resolved `hearth.note` is the active card → **LogScreen renders it unchanged**.
   - Issuer authoring: pure sanitizer extracted to **`issuer/log-page.mjs`** (mirrors `log-offer.mjs`; server injects `decodeSpaceLink`, `now` injectable for tests). Welcome `dur` authored as number + unit (hours/days) → seconds, capped 1 year; `ver` = `'w'+now`, bumps on text/sig change only. Dashboard: Welcome fieldset in `organizer.html` + load/publish in `organizer-ui.js`. **Welcome inherits the organizer's identity gradient** (no separate gradient picker in v1).

7. **First entry = exactly 1 per space, real counts after.** `readState.ts`:
   - `unreadCount(...floor=0)` — `since = max(lastSeen, floor)`; `floor = firstEnteredAt()` hides pre-join history even as the backlog streams in later.
   - `spaceBadge(sourceId, msgs, self, floor)` — returns real unread, else a **derived** `1` nudge when `floor>0 && lastSeen<floor` (no separate nudge set/storage).
   - `MainScreen.markSourceSeen` floors the watermark at `firstEnteredAt()` so **opening clears the nudge even for a space with no messages**.
   - MainScreen channel/group rows use `spaceBadge(...)` instead of `unreadCount(...)`. DMs are unchanged (point 7 is community spaces only).

**Full file list (19 files, +1668/−151):** `client/App.tsx`, `client/src/app/{communityEntry.ts(+test), AppRuntime.ts, AppShell.tsx, screens/LogScreen.tsx, screens/MainScreen.tsx}`, `client/src/channels/logPage.ts(+test)`, `client/src/moderation/organizerConfig.ts(+test)`, `client/src/notifications/readState.ts(+test)`, `issuer/{log-page.mjs(new), log_page_test.mjs(new), organizer-server.mjs, organizer-ui.js, organizer.html}`, plan doc.

---

## 3. Key invariants / design decisions (easy to lose — DON'T undo)

- **First entry = the join moment, not cold-start/switch.** This is the whole migration story. Do not add a `recordEntry` call in `loadWorkspaceState`/`activateWorkspace` — it must stay only in `enroll()`.
- **Point 7 nudge is DERIVED** from `firstEnteredAt` + `lastSeen`, not a stored set. Keep it that way (simpler, self-healing).
- **`floor` default is 0** on `unreadCount` → every existing caller is unchanged. Existing members (`firstEnteredAt=0`) get identical behavior everywhere.
- **Welcome/note versions must never collide** — `w` vs `n` prefix. This is what makes the reopen contract (point 3) work across the welcome→letter hand-off.
- **Wire caps live in TWO parsers** — `client/src/moderation/organizerConfig.ts` and `issuer/log-page.mjs`. Keep in lockstep.
- **LogScreen renders one `hearth.note`** — welcome vs letter selection is entirely in `resolveLogPage`. Don't add welcome-specific branches to LogScreen.

---

## 4. Test status + the flakiness gotcha

Green: `npm run verify-deps` ✓ · `npm run typecheck` ✓ clean · new/affected tests ✓ · issuer `node --test log_page_test.mjs log_offer_test.mjs` ✓ (16/16).

⚠️ **The full `npm test` is flaky under parallel worker contention on this machine.** Last full run: 3953 passed, but 5 suites "failed" (`AppRuntime.test.ts`, `__tests__/App.test.tsx`, `MainScreen.navOriginStack.test.tsx`, `VoicePlayer.lazyfetch.test.tsx`, `PictureChip.lazyfetch.test.tsx`) — **all 5 pass `--runInBand` (verified 123/123).** These are timeouts under load, **not regressions.** To re-verify cleanly: run suspects in-band.

⚠️ **Lint:** `npm run lint` exits 1 with **2 errors — but they are PRE-EXISTING on master** (both in `src/app/ErrorBoundary.tsx`: an `import/first` rule-not-found + a `'dk'` unused var). Confirmed identical on `D:\stiq` master. My changes add **0 errors** (only ~10 `curly` house-style warnings). Don't chase them.

Re-verify commands (from `D:\w\upd\client`, PowerShell — capture `$LASTEXITCODE`, don't read gate results only through `| tail`):
```
npm run verify-deps
npm run typecheck                          # expect: clean, exit 0
npx jest src/app/communityEntry.test.ts src/notifications/readState.test.ts src/channels/logPage.test.ts src/moderation/organizerConfig.test.ts
npx jest src/app/AppRuntime.test.ts __tests__/App.test.tsx src/app/screens/MainScreen.navOriginStack.test.tsx --runInBand
cd ../../issuer && node --test log_page_test.mjs log_offer_test.mjs
```

---

## 5. How to test on device (tell the user)

- Points **2,3,4,5** (unread bubbles, reopen, letter font, un-clip) show in **any** community immediately.
- Points **1,6,7** (land-on-Updates, welcome, 1-nudge) only fire on a **genuine new join** — by design, an already-joined member reads `firstEnteredAt=0`. To see them, **install the APK then join a fresh/test community.**
- Point 6's welcome also needs the **issuer dashboard deployed** (see §8) before it can be authored.
- Quick reset for re-testing first-entry without a new join: clear the AsyncStorage key `stiq.community.enteredAt.<slot>.<cid>` (dev only).

---

## 6. Environment / build facts

- Android debug APK: `cd client && npm run verify-deps` (must print the blind-RSA line, exit 0) → `cd client/android && ./gradlew assembleDebug`. `JAVA_HOME` = `C:\Program Files\Android\Android Studio\jbr`. Output: `client/android/app/build/outputs/apk/debug/app-arm64-v8a-debug.apk`.
- ⚠️ **MAX_PATH:** a worktree Android build can trip Windows MAX_PATH. `D:\w\upd` is short, so it may be fine; if gradle fails on path length, build from an even shorter dir (memory `stiq-draft-editor-overhaul` used `D:\b`). `D:\b` currently exists as a detached worktree — check `git worktree list` before reusing.
- SSH: `root@43.98.175.213` with key `id_stiq` (memory `stiq-server-ssh-access`).
- Issuer deploy dir: `/opt/stiq-organizer/issuer` (memory `stiq-orgdash-heaviness-maintenance`). Restart `stiq-organizer` after swaps (memory `stiq-events-surface-build`).

---

## 7. What the user still owns

1. **Say "build the APK"** → then build (§8).
2. **Deploy the issuer dashboard** (separate from APK) so the welcome is authorable.
3. **Merge + push** the branch after they're happy (push may need credential re-auth — master itself is 1 ahead of origin, un-pushed).

---

## 8. Next steps (exact)

**A. Build the APK (only when the user says go):**
```sh
cd D:/w/upd/client && npm run verify-deps          # gate
# PowerShell: $env:JAVA_HOME="C:\Program Files\Android\Android Studio\jbr"
cd D:/w/upd/client/android && ./gradlew.bat assembleDebug
# → app-arm64-v8a-debug.apk ; copy to repo as stiq-updates-tab-628d1a8-arm64.apk
```
If MAX_PATH bites, build from `D:\b` (fresh worktree of the branch at a short path) instead.

**B. Deploy issuer (for point 6 authoring):** copy `issuer/{organizer-server.mjs, organizer-ui.js, organizer.html, log-page.mjs}` to `/opt/stiq-organizer/issuer`, then restart `stiq-organizer`. (`log-page.mjs` is NEW — don't forget it, or the server import fails.)

**C. Finish the branch (after device sign-off):** merge `claude/updates-tab-overhaul` → master (fast-forward or `--no-ff`), then push (cred re-auth likely). Consider running `superpowers:finishing-a-development-branch`.

---

## 9. Resume checklist for post-compaction me

- [ ] `cd D:/w/upd` — confirm branch `claude/updates-tab-overhaul` @ `628d1a8`, clean tree.
- [ ] node_modules junction still present? `ls D:/w/upd/client/node_modules/@noble/hashes/sha256.js` should exist.
- [ ] Has the user said "build the APK"? If yes → §8.A. If no → keep holding.
- [ ] Nothing here is pushed/merged/installed yet.
