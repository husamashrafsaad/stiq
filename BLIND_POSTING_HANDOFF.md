# Blind Posting + Advisory Moderation — Handoff

_Last updated: 2026-07-02 (latest commit `b8f7aae` — advisory moderator-console UI). Branch `claude/unruffled-ritchie-32f612` (worktree `unruffled-ritchie-32f612`). Commits NOT pushed._

---

## 0. CURRENT STATE (read this first)

**The whole feature is built, tested, committed, and deployed to the test server.** The only thing left is the **first successful on-device end-to-end test**, which hasn't happened yet.

- **Server (test box `root@43.98.175.213`): fully deployed + verified.** Relay accepts blind posts (live smoke-tested), organizer emits **v3** join codes with the community key, the token-draw mailbox works, and there's a **Tokens** dashboard panel.
- **Phone (`R5CW41A60JP`): new APK installed.**
- **What has NOT worked yet:** the user posted, but from their **existing v2 identity** (installed APK with `adb install -r`, which kept old data) → post came out **normal, not blind**. No community key on that identity → blind path never engaged.

### THE IMMEDIATE NEXT STEP
The user must do a **clean fresh v3 enrollment**:
1. Clear app data (Android Settings → Apps → Stiq → Storage → Clear data).
2. Generate a **fresh** join code on the dashboard (each has a single-use invite).
3. Open Stiq → paste code → enroll → let it connect → post.

Then verify on the relay (see §7). Expected: the post is **throwaway-signed**, carries `stiq_token`/`stiq_sig`/`stiq_attr` tags, and a **token-draw** appears in the organizer log first.

**Two bugs were found + fixed during on-device testing** (both from a bad patch transfer — see §6). The most recent (`TOKENS_PER_EPOCH` undefined) would have crashed every token draw, so the E2E genuinely could not have worked before it was fixed. It is fixed + deployed now.

---

## 1. What this feature is (the model — LOCKED)

Make the **relay blind to which npub authored a post**, while keeping strict per-post anti-spam and **remove-nothing, reversible** moderation. Decided with the user over many iterations:

- **Relay-blind, NOT organizer-blind.** The npub *is* the identity; members + mods see it, the **relay does not**. Each post is signed by a **fresh throwaway key** and carries:
  - `stiq_token` + `stiq_sig` — a per-post **blind-RSA anti-spam token** (RFC 9474), verified by the relay against the published issuer key + a spent-set.
  - `stiq_attr` — the author's real npub + a self-attestation, **NIP-44-encrypted to a shared community key** every member holds. Members decrypt it to attribute; a relay/host can't.
- **Tokens are publish-only, un-revocable** (blind-signed ⇒ organizer can't link a token to an npub ⇒ can't kill a member's posting). Anti-spam is **per-wallet, not per-human** (accepted — no zero-knowledge RLN; "light version").
- **Moderation removes NOTHING.** Mods broadcast signed **kind-1984 advisories** telling clients to *render* an author's/post's content in the **mod log** instead of the feed. Three forms: standing (`log-user`/`unlog-user` on an npub), single (`log`/`restore` on an event id), batch (`log-batch` past ids). Reversible, latest-wins, roster-gated. Ban-by-npub works because clients resolve the REAL author from the decrypted `stiq_attr`.
- **Anyone can host a relay** — a host runs on the published issuer *public* key only, sees only ciphertext + token + throwaway sig. Cross-relay double-spend CRDT = **deferred** (one relay for now).
- **Blind scope (user's choice):** feed posts, comments, articles, **reactions/votes, polls, voice**. NOT channels (NIP-28), NOT NIP-29 groups (the relay group-guard REQUIRES the real npub), NOT DMs (already ephemeral), NOT mod actions / organizer config (must be npub-signed so the roster/organizer verify them).

---

## 2. Server deployment (test box)

- SSH: `ssh -i ~/.ssh/id_stiq root@43.98.175.213` (NOT `stiq@`; key `id_stiq`).
- **Relay:** binary `/usr/local/bin/stiq-relay` (service `stiq-relay.service`, runs as `stiq`, workdir `/var/lib/stiq-relay`). Config `/etc/stiq-relay/config.json`. Rollback backup: `/usr/local/bin/stiq-relay.bak.1783001218`. Cross-compiled `GOOS=linux GOARCH=amd64 CGO_ENABLED=0 -trimpath`.
  - NIP-11 now advertises `max_content_length=65536`, `max_event_tags=1000` (proof the new binary is live).
  - Live smoke test PASSED: bogus token → "invalid blind-post token"; 70 KB event → "event too large"; no-token non-member → "not a member".
- **Organizer:** `/opt/stiq-organizer/issuer/` (service `stiq-organizer.service`, runs as `stiq`, node v20). Rollback backups: `organizer-server.mjs.bak.*`. Dashboard is **password-gated** (`dashboard_auth/env` → `STIQ_ORG_PASSWORD`, 8 chars).
  - Community code is **v3**; `community_key.b64` minted = `is4pZWNuIBIRFTgCRQZCdk+os+DBASZb9Zpo2+cWqiE=`.
  - Verified a freshly-generated **join code carries `ck`** (the community key).
  - `/api/token-policy` GET/POST working; `token_policy.json` persists the quota (default 50/member/day, currently 50).
- **Relay onion (unchanged):** `ws://3uuljqeievngydytuwjxviz4wjf3pjajqpxjv722pnjtbym5jq7iayyd.onion`.

**⚠️ Onboarding caveat:** the organizer now emits **v3** join codes, which the **OLD shipped APK rejects** (`SUPPORTED_VERSIONS={1,2}`). Only the **new** APK (on `R5CW41A60JP`) can join. Existing v2 members' posting is unaffected (relay is backward-compatible).

---

## 3. Client APK

- Built `assembleDebug` from the worktree. Needed `client/android/local.properties` = `sdk.dir=D\:\\Programs` (SDK at `D:/Programs`; JDK17 = Android Studio `jbr`). `npm run verify-deps` green.
- Output: `client/android/app/build/outputs/apk/debug/app-debug.apk` (290 MB, all ABIs, Hermes bundle). `com.stiq.client` / "Stiq".
- Installed on `R5CW41A60JP` via `adb install -r` (kept old data — hence the old identity is still active).
- Rebuild: `cd client/android && JAVA_HOME="/c/Program Files/Android/Android Studio/jbr" ./gradlew assembleDebug`. adb at `D:/Programs/platform-tools/adb.exe`.

---

## 4. Commits (branch `claude/unruffled-ritchie-32f612`, NOT pushed)

```
b8f7aae client: advisory-only moderation in the moderator console  (§8 #2 — NOT in an APK yet)
8e71e9f docs: blind-posting handoff (state, deploy, gotchas, next steps)
1373bfb organizer: Tokens dashboard panel + fix undefined TOKENS_PER_EPOCH
797baac client: auto-draw blind posting tokens on relay connect   (the "last hop")
28b1ce9 fix(organizer): restore community-key mint + /api/sign-tokens
d2eef17 Blind posting + advisory-only moderation (relay-blind authorship)
```
The main checkout `D:\stiq` (master) has the USER's unrelated uncommitted work (`channels/*`, `ui/GradientAvatar.tsx`) — **left untouched.** `client/android/local.properties` is untracked (machine-specific).

**Verification (latest `b8f7aae`):** `tsc` 0 errors, **jest 868 passing (116 suites)**, full **Go relay suite green** (incl. `blindpost_integration_test.go`: blind-post accept / double-spend / weight / draw-mailbox). The console change is **not built into an APK yet** — the on-device APK is still the one from §3.

---

## 5. Architecture map (key files)

**Relay (Go):**
- `internal/policy/weight.go` — size/tag weight gate (wired into `relayapp/relay.go` RejectEvent after signature).
- `internal/policy/membership.go` — `handleBlindPost` + `hasToken` (per-post token gate; admits throwaway-signed content w/ valid unspent token, binds NO npub); draw-mailbox kinds 9024/9025 via PoW.
- `internal/membership/store.go` — `Spend(tokenID)` (spent-set, no bind).
- `internal/config/config.go` — `MaxEventBytes`/`MaxTagsPerEvent` (default 64KiB/1000) + NIP-11.
- `internal/ratelimit/ratelimit.go` — skips token-bearing events.

**Client (`client/src/blind/`):** `protocol.ts`, `attribution.ts` (encrypt/verify author to community key), `wallet.ts` (EpochWallet: draw/add/spend), `blindTokenSource.ts` (makeMint), `blindPost.ts` (toBlindEvent/readBlindAuthor), `blindSigner.ts` (BlindSigner — the write seam), `identity.ts` (resolveAuthor — the read seam, cached), `communityKey.ts` (shared key store + active), `drawExchange.ts` (Tor token-draw `runTokenDraw`).

**Client wiring:** `feed/feed.ts` + `moderation/filter.ts` + `feed/voting.ts` resolve the REAL author via `resolveAuthor`; `moderation/advisory.ts` (builders + `advisoryOverlay`); `onboarding/community.ts`+`join.ts` parse v3 `ck`; `app/AppRuntime.ts` (`feedSigner` swap at post/comment/vote/poll/voice; `completeEnrollment` stores community key; `drawTokens()`/`walletBalance()`; `moderatorLogUser/Unlog/LogEvent/LogBatch`); `App.tsx` (`maybeDrawTokens()` on relay connect — the last hop).

**Organizer (`issuer/`):** `organizer-server.mjs` (v3 community/join code + `community_key.b64` mint; `/api/sign-tokens`; `drawTokensForMember` = verify credential + per-cred/epoch quota + batch blind-sign; `TOKENS_PER_EPOCH` live from `token_policy.json`; `/api/token-policy`), `mailbox.mjs` (Tor draw handler 9024→9025), `organizer.html`+`organizer-ui.js` (Tokens panel).

---

## 6. Gotchas + fixes (IMPORTANT — don't repeat)

1. **Edited the organizer in the MAIN checkout, not the worktree.** `issuer/` files were edited at `D:\stiq\issuer\` (on master). Transferred to the worktree via `git diff | git apply` + `git restore` on master. **The patch DROPPED hunks** (a linter partially reverted the main-checkout file before the diff): first the community-key mint + `/api/sign-tokens` (fixed in 28b1ce9), then — found later — the **`TOKENS_PER_EPOCH` const definition itself** (fixed in 1373bfb). Both slipped past `node --check` (runtime refs inside handlers). **RULE: edit files in your OWN worktree; after any cross-worktree move, `grep -c` every moved symbol's DEFINITION (not just uses) + `node --check`.**
2. **`TOKENS_PER_EPOCH` was used-but-undefined** → every token draw would `ReferenceError`. This is why the E2E couldn't work even with a perfect fresh join. Fixed + deployed.
3. **Community key delivery:** v3 community/join code carries `ck`; client stores it at `completeEnrollment` + loads it at `init` via `setActiveCommunityKey`. Old v2 identities have no key → BlindSigner falls back to normal posting (safe).

---

## 7. How to verify on the relay (server-side, no phone needed)

SSH in, then from `/opt/stiq-organizer/issuer` (has `ws` + `../client/node_modules/nostr-tools`), run a small `.mjs` that connects to `ws://127.0.0.1:3334` and `REQ {kinds:[1,1111,30023,7],limit:50}`. A **blind post** = has a `stiq_token` tag; its `pubkey` is a throwaway (not the npub); it carries `stiq_attr` (ciphertext the relay can't read). Also check the organizer journal for token-draw activity:
```
journalctl -u stiq-organizer.service --since "-15 min" | grep -iE "drew|draw|token|credential"
```
(Enroll-mailbox spam "Invite code not found/already used" is old replayed events — harmless.)

---

## 8. What remains

1. **On-device E2E with a CLEAN fresh v3 join** (the real test — see §0).
2. ~~**ModeratorConsole.tsx advisory BUTTONS**~~ — **DONE (commit `b8f7aae`).** The console now issues the advisory directives: Reports tab has **"Send to log"** (standing `log-user` on the real author) + **"Also move their past posts"** (`log-batch`) + **"Log post"** (single `log-event`); the **"Bans" tab is now "Logged"** — a unified list of advisory standing-rule authors + legacy hard-bans, each with **"Restore to feed"** (`unlog-user` / `unban`). New `AppRuntime.getLoggedAuthors()`/`getAuthorEventIds()`, `advisory.loggedAuthorsFrom()`. **Everything matches on the REAL npub** (`resolveAuthorPubkey`). An adversarial review (8 findings, all confirmed + fixed) caught the critical bug that `PendingReport.authorPubkey` was a blind post's *throwaway* signer — fixed at the source in `queue.ts` (also fixes the latent legacy-ban case; makes `checkModLimit` count advisory actions; makes "Send to log" clear an author's other reports from every moderator's queue). tsc 0 / jest 868 (+6) / lint clean.
3. **Cross-relay spent-set CRDT** (deferred; one relay for now).
4. Consider **removing/reworking the kind-9011 binding** for blind members (currently a fresh enroll still publishes npub↔credential to the relay; posts are still blind, but the binding is more exposure than the pure model wants).
5. **Post ⋯-menu "Hide user" still keys on `event.pubkey`** (a blind post's throwaway) — MainScreen `onModeratePost(ev.id, ev.pubkey, 'hideUser')`. Pre-existing; the console path is fixed, but the post-menu ban/hide should also resolve the real author for blind posts (route through the advisory model or `resolveAuthorPubkey`).

Persistent memory: `stiq-blind-posting-advisory-moderation.md` (index in `MEMORY.md`).
