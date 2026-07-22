# HANDOFF — Draft embeds v2 (request-to-access) + one editor everywhere

**Date:** 2026-07-22
**Plan executed:** `C:\Users\husam\.claude\plans\we-have-recently-launched-buzzing-hopper.md`
**Method:** 7 Sonnet agents in 4 waves (user directive: *"exclusively sonnet agents"*).
**Status:** ALL 7 PHASES COMPLETE + COMMITTED. Relay config deployed. **NOT merged to master.**

---

## 1. Where everything is

| | |
|---|---|
| Worktree | `D:\stiq\.claude\worktrees\draft-editor-overhaul` |
| Branch | `worktree-draft-editor-overhaul` |
| Branch base | `c2de575` (a clean ancestor of master — no rebase needed) |
| HEAD | `57efca0` |
| Feature commit | `9fce1ef` — the whole feature, 46 files, +5310/−1010 |
| Master merge | `aa7777d` — master @ `c8eb7b7` (UI smoothness P0–P6), 7 conflicts |
| Gap fixes | `2e58765` (three audit gaps) + `57efca0` (notif source) |
| `client/node_modules` | junction to the main checkout's — **already present, works** |

**⚠️ `master` moved to `c8eb7b7`** — the UI-smoothness P0–P6 line landed there after this branch
took its first copy at `4fcca15`. That merge is now IN (`aa7777d`); see §5a for what the conflicts
actually were, because two of them would have silently broken things if resolved the obvious way.

An earlier version of this doc said master was at `4fcca15` and free. That was true when written and
is no longer. Re-check `git log --oneline -1 master` before assuming anything here about master.

---

## 2. THE ONE OPEN DECISION

Merging **to** master is still not done, and is still the only open decision. (Master has been merged
**into** the branch — the other direction — at `aa7777d`.)

Nothing is pushed. Everything below is reflog-reversible.

**To finish:** master is an ancestor of HEAD, so a plain merge fast-forwards. This repo's convention is
explicit merge commits, so use `--no-ff` via a throwaway worktree (master isn't checked out, so you
can't `git merge` into it in place):

```sh
cd D:/stiq
git worktree add /d/tmp/master-merge master
cd /d/tmp/master-merge
git merge --no-ff worktree-draft-editor-overhaul -m "Merge: request-to-access draft embeds + one editor everywhere"
cd D:/stiq && git worktree remove /d/tmp/master-merge
```

Nothing is pushed. Everything is reflog-reversible.

---

## 3. Verification state (as of `57efca0`)

```sh
cd D:/stiq/.claude/worktrees/draft-editor-overhaul/client
npm run verify-deps      # ✅ @noble/hashes 1.8.0 resolves blind-RSA sub-paths
npx tsc --noEmit -p tsconfig.json    # ✅ 0 errors
npx eslint <changed files>           # ✅ 0 errors (pre-existing `curly` warnings only)
npx jest --runInBand                 # 3808/3815 passed; only the flake below
```

**NEVER run `npm install` / `npm ci` / `npm dedupe` here.** The junctioned tree is pinned; a bare install
hoists @noble/hashes v2 and silently kills onboarding's blind-RSA in Hermes. See `client/CLAUDE.md`.

### ⚠️ Building from THIS worktree hits Windows MAX_PATH — build through a short junction

`assembleDebug` fails in reanimated's C++ step:

```
ninja: error: mkdir(...CMakeFiles/reanimated.dir/D_/stiq/.claude/worktrees/
       draft-editor-overhaul/client/node_modules/react-native-reanimated):
       No such file or directory
```

Not a missing directory — a path over 260 chars. Reanimated's object paths embed the full source path
a SECOND time (mangled `D_/stiq/...`), so this worktree's 46-char prefix overflows. It only started
happening when the master merge brought reanimated's native build in; the main checkout
(`D:\stiq\client`, a much shorter prefix) builds fine, which is why no earlier handoff mentions it.

**`LongPathsEnabled` is already `1` on this machine and does NOT help** — the ninja shipped with
Android's cmake 3.22.1 isn't manifest-opted-in, so it still hits the old limit.

**A junction pointing AT the worktree does not work either.** Tried `D:\dw` → worktree and built from
there: Windows canonicalised the cwd straight back to the long path (same `.cxx` hash `62176f1n`,
identical error). Don't repeat that experiment.

What does work is making the worktree path itself short — gradle canonicalises the **cwd** but not the
`node_modules` junction it walks through, so a short real worktree keeps the whole chain short:

```sh
cd /d/stiq && git worktree add --detach /d/b <commit>       # detached: same branch can't be checked out twice
```
```powershell
New-Item -ItemType Junction -Path 'D:\b\client\node_modules' -Target 'D:\stiq\client\node_modules'
Set-Content 'D:\b\client\android\local.properties' 'sdk.dir=D\:\\Programs' -Encoding utf8
```
```sh
cd /d/b/client && npm run verify-deps       # NEVER npm install — see the @noble/hashes trap above
cd /d/b/client/android && JAVA_HOME="/c/Program Files/Android/Android Studio/jbr" \
  TMP=/d/tmp/gradle-tmp TEMP=/d/tmp/gradle-tmp \
  ./gradlew assembleDebug -PreactNativeArchitectures=arm64-v8a > /d/tmp/build.log 2>&1; echo $?
```

Tear down with `git worktree remove /d/b` when done. `local.properties` is gitignored, so every fresh
worktree needs it written by hand.

`client/node_modules` is a junction to the main checkout's, so reanimated's `.cxx` artifacts are SHARED
with `D:\stiq` — each distinct build path adds its own hash dir there.

Also: piping gradle through `| tail` **masks its exit code** — the first failure here reported "exit
code 0" and looked like a success. Redirect to a log and check `$?`, or grep for `BUILD FAILED`.

### The non-passing tests are a PRE-EXISTING flake — not this work
A leaked `InteractionManager` task in `client/src/ui/useScrollChrome.ts` makes a **different, unrelated**
suite fail (or crash the runner) on each full run — observed: `AppRuntime.membership`, `contentUnlock`,
`SettingsScreen.pinLockOn`, `LogScreen.hearth/modal`, `MainScreen.tabScrollRestore`, `postConfirmation`,
and (post-merge) `background/syncTask`, `blind/tokenLifecycle`. Every one passes in isolation.

**Merging master did NOT fix it.** The P4–P6 line's real-reanimated jest work was a different problem;
this leak survived. Still the reason "tests green" is a weak signal here.

Proof it isn't ours: this branch **never touches `useScrollChrome.ts`** and its entire diff contains
**zero** `InteractionManager` references; and neither master nor this branch has modified that file or
`jest.setup.js` since `c2de575`. The leak predates the branch base. Four independent agents hit it.
(The `ui-smoothness-p4-p6` session has uncommitted `jest.setup.js`/`jest.config.js` changes and may be
fixing exactly this — check before duplicating effort.)

---

## 4. What shipped

### One editor everywhere (plan Phases 1–4)
- **`FullMessageEditor` DELETED** (+ the `ChannelEditorModal` alias, + its 3 test files). Channels,
  groups, DMs, comments and the Events description now all open `ComposerScreen` with
  `variant='message'`: rich body, Aa block sheet, insert bar, gradient byline, Drafts — but no
  title/tags/label/CW/Details. **The wire shape of a sent message is unchanged.**
- **Byline:** poster's own gradient circle in the feed; the space's gradient in the space's *shape*
  (octagon/square/hexagon/diamond) when posting into one. Fixed `seed="me"`, which made every
  un-gradiented user share one identical swatch. Deleted `· anonymously` (the only such copy in the app).
- **Long-press Drafts** flushes the draft and flashes **"Saved ✓"** locally. The global `Toast` is
  deliberately NOT hijacked — it only ever announces relay-confirmed sends (`client/src/ui/Toast.tsx`).
- **Message-mode drafts persist per location**, keyed `inProgressDraftId(location)`, deleted on send.

⚠️ **Deviation from plan, deliberate:** `useInProgressDraft.ts` was **kept**, not retired. Both writers
already converge on the same DraftStore row; the hook covers the compact bubble's keystrokes, which
`ComposerScreen` cannot reach (it isn't mounted until "expand" is tapped). Its scope was narrowed and
documented instead. There is still exactly one source of truth.

### Draft embeds: the token is no longer the content (Phases 5–7)
`stiq:draft:` **v1 was a self-contained blob** — whoever held the token held the writing.
**v2 is a pointer:** `{v:2, id, ti?, sn, p?, an?, ag?}` — a title, a ≤150-char excerpt, author identity,
**and nothing else**. A test base64-decodes the token and pins the exact key set, so a
body/tags/label/CW cannot ride along. That test is the security property; don't weaken it.

Access = **request → approve → deliver**, modelled on the existing space-join flow rather than a new
mechanism:
- `Kind.DraftAccessRequest` **1987** — sealed request (`Identity.sealForPeer`, as join notes do)
- Grant/revoke doc on `Kind.AppData` **30078**, `d = "draft-access:<draftId>"`, folded by
  `foldDraftAccess` which mirrors `foldInvites` line-for-line
- `Kind.DraftDelivery` **30500** — the frozen snapshot, NIP-44-sealed per approved reader,
  `d = "draft-delivery:<draftId>:<requesterPubkey>"`
- Comments reuse the comment stack **verbatim** via a synthetic root
  `{id: shareId, pubkey, kind: DRAFT_COMMENT_ROOT_KIND = 800_001}` (≠ `Kind.Post`, so `buildPostComment`
  takes the kind-1111 branch). Zero changes to `comments.ts` / `thread.ts` / relay.

**Key files:** `client/src/feed/draftAccess.ts` (new), `client/src/feed/draftEmbed.ts`,
`client/src/feed/components/EmbedReader.tsx`, `client/src/feed/components/DraftAccessScreen.tsx` (new),
`client/src/app/AppRuntime.ts` (9 new methods), `client/src/notifications/notifications.ts`.

**NavTargets** (both keyed on the stable `shareId`):
```ts
| {kind: 'draft_requests'; draftId: string}                    // owner's Manage-access queue
| {kind: 'draft_reader'; draftId: string; ownerPubkey: string} // requester's unlocked reader
```

---

## 5. Four bugs found that would have shipped silently

1. **`Kind.DraftAccessRequest`/`DraftDelivery` were never added to `FEED_KINDS`/`SUBSCRIBED_KINDS`** —
   `RelayClient`'s ingest gate would have dropped **every** access event. Fails closed, no error, no log.
   Now wired + pinned in `contracts/index.test.ts`.
2. **`App.tsx` never passed the runtime callbacks down.** The props are optional ⇒ 0 typecheck errors,
   all tests green, **feature 100% inert**. Now pinned by `client/__tests__/App.draftAccessWiring.test.tsx`,
   which spies on the **real `AppRuntime.prototype`** (not a mocked module) and was regression-verified by
   renaming a prop and watching it fail. *This is the reason the on-device pass is non-optional.*
3. **Two `_notifCache` invalidation holes:** `denyDraftAccess` publishes nothing, so nothing would ever
   invalidate the cache; and `getMyDraftDelivery`'s decrypt resolves *after* `storeVersionOf` already
   bumped, so the "access granted" row would be stuck on the pre-decrypt pass forever.
4. **Pre-existing:** `draftEmbed.ts`'s `MAX_TITLE_LEN = 200` was dead — `sanitizeSpaceName` re-clamped to
   80. Fixed with a private `sanitizeDraftTitle`; `spaceEmbed.ts`'s 80-char cap deliberately untouched
   (space/msg embeds depend on it; their suites are the regression check).

Also caught by the master merge: master added `ComposerScreen.embedTokens.test.ts` calling
`encodeDraftEmbed({body})` — the v1 API. Textually clean auto-merge, semantically broken. Fixed to the
v2 pointer form with the test's intent intact. **This is why master was merged into the branch first.**

---

## 5a. The master merge (`aa7777d`) — what the 7 conflicts actually were

Two of them punish the obvious resolution, so they are worth recording:

- **`EmbedReader` header.** Taking master's side wholesale does not compile — it references an
  `eyebrow` variable declared inside the body block this branch deleted — AND it silently drops the
  `msg &&` gate, which is the locked "a draft has no save-onward path" property. Resolution: our
  ternary + our gate, on master's `<Press>`.
- **`RefEmbed`.** Auto-merged textually **clean** and did not compile: master removed the `Pressable`
  import while this branch's `identityForward` draft card still used it, with the `({pressed}) => …`
  style form `Press` does not accept. Same class as the `encodeDraftEmbed({body})` break in §5 — a
  clean textual merge that is semantically broken. **Typecheck after merging; do not trust "no
  conflicts".**

The rest were mechanical: `MainScreen` ported `draftAccessMounted` onto master's new
`useLazyModalMount` (which fixes an Android RN 0.76 mount-already-visible bug, so adopting it was
required, not cosmetic); `ComposerScreen`/`DraftsScreen` kept our logic on master's `<Press>`
(`PressProps extends PressableProps`, so `onLongPress`/`delayLongPress` pass through and `hitSlop` 8
is the default); `GroupView` and `ChannelView.test` were both-sides-added, keep both;
`FullMessageEditor` stayed deleted (master's only change to it was the Pressable→Press conversion).

---

## 6. LOCKED DESIGN — do not "fix" these

- **v1 tokens are dead.** `parseDraftEmbed` returns the string `'legacy'`; the reader shows *"This shared
  draft uses an old format and is no longer available."* No grandfathering, never a silent misrender.
- **Revoke is forward-only.** It cannot un-send a snapshot already decrypted and cached. It republishes
  the addressable slot with a sealed tombstone (`DRAFT_DELIVERY_TOMBSTONE = '{}'`, since NIP-44 rejects
  empty plaintext) — that's what makes `approved → none` observable at all. The UI copy says exactly
  this and **must not** imply recall:
  > "*{name}* will lose access to any future updates and won't be able to open this draft again. If they
  > already viewed or saved it, this can't undo that."
- **Declining is silent and never expires.** No notification, state never resolves. Mirrors the
  space-join contract. Falls out of the data model — no special case enforces it.
- **Forking is the only onward action** and changes ownership (fresh `shareId`). There is deliberately
  **no** "re-share this exact embed" action anywhere.
- **Comments gate identically to the body.** Not approved ⇒ the section is *absent*, not disabled.
- **Frozen snapshot per grant** — a later edit does not retroactively update delivered copies.

---

## 7. Server: DONE

`/etc/stiq-relay/config.json` `allowed_kinds` **45 → 47**, appended `1987` + `30500`.

- Backup: **`/etc/stiq-relay/config.json.bak.20260722-200901`**
- Edit: order-preserving `jq '.allowed_kinds += ([1987,30500] - .allowed_kinds)'`
- **Safety diff passed** — every other key byte-identical (`9618ee3b…` both sides)
- Installed with `cat >` to preserve inode / `stiq:stiq` / 644 (`mv` would chown to root)
- **Full `systemctl restart stiq-relay`** — NOT SIGHUP; `allowed_kinds` is baked into Membership at
  construction (`relay/main.go`)
- Then **`systemctl restart stiq-organizer`** — its WS sticks CLOSING after any relay restart.
  Reconnected clean: mailbox + content-epoch connected, token-keys published in 1 attempt.
- Verified: NIP-11 on `127.0.0.1:3334` advertises both kinds; badger opened 29 tables clean.

**No relay Go code changed. No flags changed** — `content_encryption` / `read_auth_required` are still
whatever they were (see `[[stiq-token-pathway-overhaul]]`: content_encryption depends on unimplemented T5.2).

**Rollback:** restore `config.json.bak.20260722-200901`, restart relay **and** organizer.

Ordering is safe: prod now *accepts* the new kinds while no client sends them yet.

Access: `ssh -i /c/Users/husam/.ssh/id_stiq root@43.98.175.213` (**root@**, not stiq@; no password auth).
⚠️ The auto-mode classifier blocks long compound SSH commands — run them one at a time.

---

## 8. What's left

**Blocking-ish**
1. **Merge to master** — §2 above. Still open.
2. **On-device pass, two identities (SM-S918B)** — STILL NEVER RUN, and still the real gap. Plan step 6:
   from A share a draft → B sees only the teaser (excerpt, no body, no comments) + "Request access" → A
   approves from Manage-access → B unlocks the full article view + comments → B comments, A sees it → A
   revokes → B's *next* open is denied → B forks into their own Drafts (new `shareId`, owned by B). Also
   confirm an **old v1** draft embed shows "no longer available". Given bug #2 in §5 hid behind green
   tests, treat this as required, not optional.

   Add one case the original plan didn't have: **leave B sitting ON the teaser while A approves**, and
   confirm it unlocks WITHOUT backing out. That is the `accessVersion` fix (§8a) and it is the exact
   thing a unit test can only approximate.

**Closed since the first draft of this doc** (audit → fixes, commits `2e58765` + `57efca0`)
- ~~Comment-thread drafts don't persist~~ → `DraftLocation` gained a `comment` variant with its own
  `inProgressDraftId` namespace. Wired at the FEED POST thread only, of the four CommentComposer
  surfaces, because only that one has a proven "reopen this thread by id" path — a persisted draft that
  can't be reopened is worse than none. The other three keep their previous behavior deliberately.
- ~~Access notifications reuse the group-join / DM prefs toggles~~ → real `drafts` category (in-app +
  push + both settings toggles + its own notif-center chip and glyph), defaulting ON so upgrading
  installs behave identically.
- ~~Live unlock is fragile~~ → see §8a; this one was a genuine latent bug, not a polish item.

**Still open**
3. **`useScrollChrome` `InteractionManager` leak** (§3) — pre-existing, NOT fixed by the master merge.
4. **Events uses `bodyOnly` + `showByline`, not `variant:'message'`** as the plan's §2C said. Deliberate
   and arguably better: `bodyOnly` keeps the article word ceiling, which event descriptions need (the
   event-doc wire clamps hard). The actual ask — the byline appears — is satisfied. Flagged only so the
   next reader doesn't "fix" it back.

### 8a. The live-unlock bug the audit found (fixed, `2e58765`)

`EmbedReader` re-ran its access check ONLY because `App.tsx` passes the draft callbacks as inline
arrows, so their identity changed every parent render and the effect re-fired as a side effect. Nothing
in the chain is memoized, so it worked — by accident.

Wrapping those callbacks in `useCallback` — an ordinary perf change, and master just merged an entire
interaction overhaul — would have stranded an approved reader on "Requested · waiting for the owner"
until they backed out and re-entered. No test would have failed.

Fix: `AppSnapshot.storeVersions.draftAccess` (the access kinds + `AppData`, plus the two counters that
move with no relay-visible event: a silent deny, and a delivery decrypt resolving after `ver` was read),
threaded to `EmbedReader` as `accessVersion` and made the effect's real dependency. The regression test
freezes every callback identity so `accessVersion` is the only thing that can drive the unlock; it was
verified by removing the dependency and watching it fail.

---

## 9. Agent-orchestration notes (if resuming with agents)

User directive: **exclusively Sonnet agents**, effort ≤ high (`[[stiq-agents-sonnet-high-effort]]`).

Agents share ONE worktree — parallel edits to the same file clobber each other. I sequenced by
**exclusive file ownership**, handing `MainScreen.tsx` from wave to wave; it was the hot file every
agent wanted. Each prompt listed owned files, forbidden files, and "if you need a change in a file you
don't own, report it — don't make it." That worked: two agents independently converged on the same
NavTarget shapes with no reconciliation pass.

Waves run: (1) foundation + wire-tests + Phase 4 → (2) title-cap fix → (3) reader + notifications →
(4) Manage-access UI + `App.tsx` wiring.

---

## 10. Pointers

- Memory topic file: `C:\Users\husam\.claude\projects\D--stiq\memory\stiq-draft-editor-overhaul.md`
- Supersedes the v1 draft embed: `[[stiq-embeds-everywhere-drafts]]`
- Precedent mirrored, not modified: `client/src/channels/membership.ts`, `groupCrypto.ts`,
  `GroupView.tsx` (join-request queue UI), `AppRuntime`'s `requestToJoin`/`approveJoin`/`denyJoin`
- Build/env gotchas: `client/CLAUDE.md`, `[[stiq-worktree-typecheck]]`, `[[stiq-relay-go-build-env]]`
