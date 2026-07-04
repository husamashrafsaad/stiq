# Anonymization Enforcement + Community-Key Confidentiality — HANDOFF

**Date:** 2026-07-04. Two goals for a fresh session:
1. **Restore the anonymization enforcement** (built + verified last session, then LOST — see §0).
2. **Make community content confidential** — "no community key → can't read anything" (new requirement, not yet designed/built).

Impersonation ("post as someone else") was investigated and is **already prevented** — no work needed (see §4).

---

## 0. WHAT HAPPENED / WHAT'S SAFE / WHAT'S LOST — READ FIRST

Last session, mid-work, the git worktree `hungry-rhodes-f2b03c` was **removed by an external process**
(gone from `git worktree list`; only a `client/node_modules` symlink husk remains). Consequence:

- ✅ **SAFE (committed + merged + deployed):** the **draw-brick fix** — commits `279a51f`
  (`tokens: self-heal draw when the community quota is below the draw batch`) + `c953da3` (docs).
  Merged to master, pushed, **organizer redeployed**, **APK built + installed to device R5CW41A60JP**.
  This is unrelated to the two goals below; it's done. Verify it's in history:
  `git -C /d/stiq log --oneline | grep 279a51f`.
- ❌ **LOST (uncommitted → discarded with the worktree):** the **anonymization enforcement** — 8 edited
  files, `tsc`+`jest 1170` green but never committed. **It must be re-created from §1 of this doc.**
  The full logic + verified code is preserved below precisely so it can be rebuilt.

**LESSON (do this in the new session): COMMIT EARLY.** Re-create §1, then commit it before doing
anything else, so a worktree cleanup can't wipe it again.

**Master moved on.** `/d/stiq` (main checkout) is on `master` at `4014ccd` (12 commits ahead of a
stale origin — includes other sessions' mod-log work). Two of those overlap the anonymization files
and CHANGE how to integrate — see §1.4 "Reconcile with evolved master". Start the rebuild from a
**fresh worktree off current master**, not the dead `hungry-rhodes` or the stale `kind-borg-355cb9`
(which is back at `75aaeac` and has no `client/node_modules`).

---

## 1. GOAL 1 — Restore the anonymization enforcement

### 1.1 The threat it closes (why)
A blind post is signed by a throwaway key and carries (a) an anti-spam **token** and (b) an encrypted
**`stiq_attr`** attribution tag — a member-signed attestation, encrypted to the community key, that
ties the throwaway signer to the author's real npub. The relay **ignores** `stiq_attr` (blind by
design; `relay/internal/policy/membership.go` comment: *"the stiq_attr tag, which the relay ignores"*).

**Attack:** a patched client spends a valid token but **omits or garbles `stiq_attr`**. The relay
accepts it (token + throwaway signature valid). Every member's client fails to attribute it →
`resolveAuthor` falls back to the throwaway pubkey → the feed **shows it** as an anonymous post that
maps to no member. Each such post uses a fresh throwaway key, so a moderator can only hide it one id
at a time and can **never ban the author**. That's "publish with your tokens but anonymize your npub."

**Product decision (from the user):** *hide it + show it in the Mod Log*, **client-only** (the relay
can't verify attribution without breaking blindness; a mere presence-check is spoofed with garbage
bytes). The user also confirmed the anonymous author is still token-bounded (one token per post), so
this is about accountability, not unbounded spam — and that a keyless/wrong-key client seeing **nothing**
is DESIRED, not a bug (see §1.5 — do NOT add a "fail-open" guard).

### 1.2 The choke-point predicate (NEW — `client/src/blind/identity.ts`)
Add after `resolveAuthorPubkey`. Routes through the cached `resolveAuthor` (no extra decrypt):

```ts
/**
 * True iff `event` is a blind post (it spent a token) whose attribution does NOT resolve to a real
 * member — a token was spent but no valid, member-signed attestation backs the post. That is a
 * patched client publishing under a throwaway key with the `stiq_attr` tag stripped or forged, so the
 * post can't be tied to (or moderated by) any npub. Conforming clients hide such content + log it.
 *
 * ONLY judged once the active community key is loaded: without it we can't tell a stripped attribution
 * from one we simply can't decrypt yet, so return false (defer) rather than wrongly flag a legit post.
 */
export function isUnattributedBlindPost(event: {id: string; pubkey: string; tags: string[][]}): boolean {
  if (!isBlindPost(event)) return false;
  if (!getActiveCommunityKey()) return false;
  return !resolveAuthor(event).blind;
}
```
`isBlindPost`, `getActiveCommunityKey`, `resolveAuthor` are all already in scope in identity.ts.

### 1.3 The five wiring points (my verified reference — against `75aaeac`-era code)
1. **Feed drop** — `client/src/moderation/filter.ts`, `buildModeratedFeed`, right after the
   `filterFeed(...)` call (unconditional, before the `if (autoCfg)` block):
   ```ts
   feed.visible = feed.visible.filter(p => !isUnattributedBlindPost(p));
   ```
   Import: `import {resolveAuthorPubkey, isUnattributedBlindPost} from '../blind/identity';`
2. **Thread/comment drop** — `client/src/app/AppRuntime.ts`, `moderatedThread`:
   ```ts
   return partitionThread(tree, ev => isModeratorHidden(ev, modHides) || isUnattributedBlindPost(ev));
   ```
   Add `isUnattributedBlindPost` to the existing `'../blind/identity'` import.
3. **Mod-Log surface** — `client/src/moderation/modlog.ts`. Add a reason + reportType constant, and
   surface unattributable posts/comments as automatic (no-moderator) entries mirroring the auto-hide
   block. Constants:
   ```ts
   export const UNATTRIBUTED_REASON = 'Auto-removed: no member signature (unattributable)';
   /** reportType flair; a STRUCTURAL removal (no member to reinstate) → detail sheet hides Restore. */
   export const UNATTRIBUTED_REPORT_TYPE = 'unattributable';
   ```
   Entry shape (per event that `isUnattributedBlindPost(ev)` matches, over kinds
   `[Post, Article, Poll, KIND_VOICE_MESSAGE, Comment]`): `{key: 'unattr:'+ev.id, action:'hide',
   targetType: isComment(ev)?'comment':'post', target: ev.id, targetContent: ev.content,
   moderatorPubkey:'', moderatorNpub:'', timestamp: ev.created_at, reason: UNATTRIBUTED_REASON,
   reportType: UNATTRIBUTED_REPORT_TYPE, where: resolveWhere(store, ev), auto: true}`. **No
   `targetAuthorPubkey`** — the absence of an author is the point. Imports needed:
   `KIND_VOICE_MESSAGE` from `'../feed/voice'`, `isUnattributedBlindPost` from `'../blind/identity'`.
4. **Suppress the inert Restore button** — `client/src/app/screens/GuideAndLog.tsx`. An unattributable
   hide is structural (no member to reinstate) and `isUnattributedBlindPost` ignores restore events,
   so the Restore action would be a no-op. Add `unattributable: boolean` to the local `RowModel`, set
   it `= e.reportType === UNATTRIBUTED_REPORT_TYPE` (import the const from `'../../moderation/modlog'`),
   and gate the button: `isModerator && onRestore && row.action === 'hide' && !row.unattributable`.
5. **Viewability** — the Mod-Log entry carries `targetContent`, so the card + detail sheet show the
   removed content. For "View post & comments", the post is dropped from the feed so it isn't in
   `feed.items`/`feed.log`. **On current master this is already solved** by `AppRuntime.feedItemFor(id)`
   (resolves any post from the store) which `getLogPost` already uses — so you likely DON'T need my old
   `getLogPost` `toFeedItem` fallback. Verify `feedItemFor`/`getLogPost` returns the post for an
   unattributable id (it should — it's a real cached event).

### 1.4 Reconcile with evolved master (IMPORTANT — files changed under you)
- **`buildModLog` now reuses `filterFeed`** over posts+comments (`modlog.ts` ~line 259:
  *"Reuse the FEED'S EXACT routing (filterFeed)…"* → `const {moderationLog} = filterFeed(candidates, …)`).
  → The CLEANEST integration now is to route unattributable posts INSIDE `filterFeed` itself (a branch
  that pushes them to `moderationLog` and `continue`s), so the feed-drop AND the mod-log-surface both
  fall out of ONE place instead of my two separate edits. Caveat: `filterFeed`'s `moderationLog` is
  `ModerationEntry[]` built by `entryFor(post, report)`, which needs a report Event — an unattributable
  post has none. So either (a) synthesize a marker entry + teach `buildModLog`'s mapping to emit the
  `auto/reason/reportType` fields for it, or (b) keep my two-point approach (drop in `buildModeratedFeed`
  + a dedicated block in `buildModLog`) which is simpler and already verified. **Recommend (b)** unless
  you want the unification.
- **`feedItemFor` exists** (viewability already handled) — see §1.3 point 5; skip the old getLogPost edit.
- `filterFeed` + `buildModeratedFeed` are otherwise structurally unchanged from what I built against.

### 1.5 Do NOT add a "fail-open" guard (explicit user decision)
I proposed guarding the "wrong community key → every post flagged unattributable → empty feed" edge by
failing open (show as anonymous if nothing attributes). **The user rejected this**: a client without
the (correct) community key should see **nothing**. So strict hiding is correct — leave it strict. The
"empty feed on a wrong key" outcome is acceptable/desired. (This dovetails with Goal 2.)

### 1.6 Tests (re-create — all passed last time, `jest 1170`)
- `identity.test.ts` (`isUnattributedBlindPost`): valid attestation → false; garbage `stiq_attr` →
  true; `stiq_attr` tag stripped → true; non-token post → false; **key not loaded → false (defer)**.
  Build an unattributed event with `assembleBlindEvent({kind,…}, [token], generateSecretKey(), 'garbage')`;
  a valid one with `toBlindEvent(...)`; set the key with `setActiveCommunityKey(mintGroupKey())`.
- `filter.test.ts` (`buildModeratedFeed`): drops the unattributable post, keeps attributed + plain;
  and keeps it when the key is unloaded (defer).
- `modlog.test.ts` (`buildModLog`): surfaces an unattributable post as `auto:true`, `action:'hide'`,
  `reason=UNATTRIBUTED_REASON`, `reportType=UNATTRIBUTED_REPORT_TYPE`, `targetContent=<body>`,
  `moderatorNpub=''`, `targetAuthorPubkey=undefined`; classifies a kind-1111 one as `'comment'`; does
  NOT list a properly attributed blind post.

### 1.7 Out of scope (flag, don't silently skip)
- **Reactions/votes (kind 7):** an unattributable *vote* isn't hidden by this — a distinct,
  token-bounded concern (vote-count inflation) worth a follow-up. `feed/voting.ts` resolves the voter
  via `resolveAuthorPubkey` → a throwaway counts as a unique voter.

---

## 2. GOAL 2 — Community-key confidentiality ("no key → can't read anything")

### 2.1 The reality today (the gap the user found)
**Blind-post CONTENT is stored in PLAINTEXT on the relay.** `assembleBlindEvent`
(`client/src/blind/blindPost.ts`) sets `content: unsigned.content` verbatim; only the `stiq_attr`
attribution TAG is NIP-44-encrypted (with the community key). So the community key today hides **who**
wrote a post, **not what it says**. The relay host — and anyone who can read the relay's store /
backups, or reach the onion and REQ — can read **every post's text**. The user's requirement ("no
community key → can't read anything") is therefore **not met today**; closing it means encrypting the
**content**, turning the community feed into a fully E2E space.

### 2.2 What "no key → no read" requires (design sketch — needs the user's sign-off on scope)
STIQ already has the crypto for this: **private channels/groups are E2E-encrypted** via
`encryptForSpace(plaintext, key32)` / `decryptForSpace(ct, key32)` in
`client/src/channels/groupCrypto.ts` (NIP-44 v2, a raw 32-byte key used directly as the conversation
key). The **community key is exactly 32 bytes** (from community-code v3
`stiq:community:3;relay;issuerPubKey;organizerNpub;communityKey`), so the same primitive applies.

Proposed shape (clients-first migration, like `bytes_per_token`):
- **Write** (`blindPost.ts`/`BlindSigner`): encrypt the content with the community key before
  `assembleBlindEvent`, and tag the event so readers know to decrypt (mirror private spaces'
  `['encrypted','nip44']`). Media (pictures/voice) ride inline as base64 in content, so they get
  encrypted for free. The SOH display-name header lives in content too → also encrypted (fine, members
  decrypt).
- **Read** (feed/identity/etc.): decrypt content with the active community key; **if it can't be
  decrypted (no key / wrong key) → don't render** (consistent with Goal 1's strict "no key → no read",
  and with the user's §1.5 decision). This unifies naturally with Goal 1: an undecryptable/unattributable
  post is simply not shown.
- **Relay:** sees only ciphertext content (already blind to authorship; now blind to content). The
  content-neutral size/weight caps still work on ciphertext (bytes ≈ proportional; weight-priced tokens
  count ciphertext bytes — fine). **Watch-outs:** any relay-side rule that inspects content (e.g.
  length/label enforcement) now sees ciphertext — audit `relay/internal/policy/*` for content-reading
  checks. Client-side auto-moderation (`autoModeration.ts` measuring length) has the key so it can
  decrypt+measure; keep that client-side.
- **Backward compat:** old plaintext posts stay readable; only new posts are encrypted. Decide a
  version/tag gate so un-upgraded readers don't choke. Sequence vs. any other clients-first migration.
- **Defense in depth (optional):** also gate relay **reads** by membership so outsiders can't even
  fetch ciphertext (the host still has the DB, but this protects against casual onion-reachers). Check
  whether the relay currently gates REQ/subscriptions at all (the write path is `Membership.RejectEvent`;
  reads may be open).

### 2.3 Security notes / open questions for Goal 2
- The community key is **static and never rotated** (`issuer/organizer-server.mjs` `loadOrMintCommunityKey`
  → `community_key.b64`, *"There is no revoke"*). So content encrypted to it is readable by every
  member forever, and there's no forward secrecy / no way to evict a member from reading future content
  without rotating the key (which would need re-distributing it to everyone — the private-space model
  DOES rotate space keys on member removal; consider whether the community wants that too).
- If the organizer ever loses/regenerates `community_key.b64`, existing members (old key) can't read
  new posts (new key) — a "key split." With Goal 1+2 strict, that shows as an **empty feed** for the
  mismatched side. The user has accepted strict "no key → no read", so this is by design, but it makes
  **backing up `community_key.b64` critical** (same 600-perms, alongside `issuer_private.pem`).
- Impersonation stays prevented regardless (see §4).
- Decide: encrypt **comments, reactions, polls, voice** too? (Comments/polls: yes, same content path.
  Reactions: content is usually a bare emoji — low value, but for uniformity maybe.)

---

## 3. ENVIRONMENT — build / verify / deploy

- **Fresh worktree off current master** (recommended): from `/d/stiq` (on `master @ 4014ccd`),
  `git worktree add .claude/worktrees/<name> -b <branch>`. Then junction node_modules so tsc/jest run:
  the worktree needs `client/node_modules` → symlink/junction to `/d/stiq/client/node_modules`, and
  `client/android/local.properties` (`sdk.dir=D\:\\Programs`) for an APK build. (Never `npm install`
  inside a worktree — node_modules is shared via junction; see memory `stiq-worktree-typecheck`.)
- **Client gates:** `cd client && npm run verify-deps` (HARD @noble/hashes gate) → `npx tsc --noEmit`
  → `npx jest` → `npx eslint <changed>` (warnings-only is the house style; 0 errors required).
- **APK:** `export JAVA_HOME="/c/Program Files/Android/Android Studio/jbr"; cd client/android;
  ./gradlew assembleDebug` → `app/build/outputs/apk/debug/app-debug.apk`. `adb` at
  `/d/Android/platform-tools`. Kill Metro (:8081) + clear `adb reverse` before any on-device test
  (stale-bundle gotcha). Device: `R5CW41A60JP` (SM-S918B).
- **Relay** (only if Goal 2 touches it): server `ssh -i ~/.ssh/id_stiq root@43.98.175.213`; binary
  `/usr/local/bin/stiq-relay`, config `/etc/stiq-relay/config.json`; build env at `D:/tools/go/bin`,
  `TMPDIR/TMP/TEMP=D:/tmp`, `CGO_ENABLED=0 GOOS=linux GOARCH=amd64`. See memory `stiq-relay-go-build-env`.
- **Organizer** (only if Goal 2 touches the join code / key): systemd `stiq-organizer` at
  `/opt/stiq-organizer/issuer`; `scp organizer-server.mjs` + `systemctl restart`. `community_key.b64`
  lives there — **back it up** before touching.

---

## 4. Impersonation — ALREADY PREVENTED (no work)

Verified in `client/src/blind/attribution.ts`. The `stiq_attr` attestation is a **self-signed**
kind-`27555` event whose `pubkey` is the author's real key, signed by that key, then encrypted to the
community key. `parseAttribution` (a) calls **`verifyEvent(attestation)`** — a BIP-340 Schnorr check
against `attestation.pubkey`, so forging "I am Bob" needs **Bob's private key**; the shared community
key only *encrypts* (everyone has it), it does **not** authenticate — and (b) requires the attestation's
`bind` tag to equal THIS post's throwaway signer, so you can't paste Bob's real attestation onto your
post (his binds his throwaway, yours is signed by yours). The only spoofable thing is the **display
name** (a lookalike), which is not npub impersonation — the true npub still shows under it.

---

## 5. MEMORY POINTERS
`~/.claude/projects/D--stiq/memory/`: `stiq-blind-posting-advisory-moderation` (the blind model + why
the relay is author-blind), `stiq-token-mint-draw-reliability` (draw-brick fix, done), `stiq-multicommunity-silo`
(per-community key/store), `stiq-channels-groups-standardization` (private-space E2E via groupCrypto —
the pattern Goal 2 reuses), `stiq-modlog-advisory-completeness` + `stiq-automod-picture-toolong`
(the mod-log/feedItemFor evolution to reconcile against), `stiq-worktree-typecheck`,
`stiq-server-ssh-access`, `stiq-relay-go-build-env`.
