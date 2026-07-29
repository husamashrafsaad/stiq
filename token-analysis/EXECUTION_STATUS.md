# Token pathway — execution status

Branch `worktree-token-pathway-analysis` (off master @fdff7ec). All work committed to the branch, **nothing pushed/merged, no prod deploys, no flag flips** (all user-gated). Two rounds of adversarial Fable review preceded execution; every phase self-verified + independently re-verified green.

## DONE + verified + committed
| Commit | What | Findings | Verify |
|---|---|---|---|
| d85f19b | 8-lens analysis + surgical plan (2 Fable rounds) | — | — |
| 71b695a | **Phase 0** — stop prod-live token loss + silent drops | F1,F2,F3,F4 | client tsc0/jest; relay go test |
| f275c91 | **Phase 1** — generalize swk hardening across all domains | F5,F6,F7,F8 | 3 trees green; regression test proven to bite |
| fdd0118 | **Phase 2 + 3.1** — per-purpose draw budget + durable draw staging | F9,F10 | client 108 token tests; issuer 27/27 |
| 27fb07e | **T4.1** — centralize token wire constants | F13 | tsc0; 112 token tests |
| 30c1821 | **T4.3** — unify all sends on the durable path; fix promoteChannelPost + reactToDM silent tails | F1/F2/F3 tail | tsc0; 79 durable/reaction tests |
| d71af9d | **T4.2** — purpose-indexed TokenPool over EpochWallet (core + staging zero-diff) | — | tsc0; 116 token tests |
| (this) | **T5.1** — `__DEV__` token/economy status surface (counts + drift verdict + failures) | F18 | tsc0; 50 tests |

**13 of 18 findings resolved** — every HIGH prod-live (F1–F4) and HIGH structural (F5,F6,F9,F10), plus the F1/F2/F3 tails, F13, F18.

Key correctness guarantees added: relay commits a token to the spent-set only after ALL reject hooks pass (F1, verified against khatru v0.19.1); channel/group/DM exhaustion keeps a visible retryable placeholder instead of vanishing (F2/F3); every issuer key set hot-reloads + client drift-detect is rotation-safe over fingerprint SETS so no domain can repeat swk on a flag flip (F5/F6); per-purpose draw buckets keyed by resolved signing-key fingerprint close the domain-sep-off 7× hole (F9); a kill mid-draw no longer loses a paid batch (F10).

## STAGED (specified, not built) — recommended next tranche
| Task | Finding | Why deferred | Where |
|---|---|---|---|
| **T3.2** expiry / per-epoch signing keys → bounded spent-set | F11 | Pruning is only safe *with* expiry (else replay hole); needs coordinated rotation deploy + regenerating keys wrong = mass brick. Pairs with T4.2 (done) for its client epoch-awareness | design in `T3.2_EXPIRY_EPOCH_DESIGN.md` |
| ~~**T5.2** non-feed decrypt paths~~ | F14 | **DONE 2026-07-29** on `claude/t52-decrypt-everywhere` — see "T5.2 executed" below | `client/src/blind/sealedEverywhere.test.ts` |
| **T5.3** media dead-path cleanup (decide-first) | F12 | Needs a product decision (never-block-posting vs per-domain pricing) | plan T5.3 |
| **T5.4** fingerprint-pin live token-keys | F16 | Small; touches the key-adoption path just changed — do with care | plan T5.4 |
| **T5.5** holder-proof / linkability notes | F15,F17 | Dark-gated / accepted-by-design | plan T5.5 |

## USER-GATED (never done autonomously)
1. **Prod redeploy** relay + organizer (root@43.98.175.213) — needed for Phase 0/1/2 relay+issuer changes to take effect. `go version -m` identical-deps discipline; restart stiq-organizer after relay swap.
2. **Per-purpose quota numbers** (T2.1) — today a no-op; if `TOKEN_DOMAIN_SEP` is later flipped on without overrides the ceiling rises 1000→7000 tokens/epoch — your economy decision.
3. **Dark-flag flips** — media_tokens_enabled, content_encryption (needs T5.2 first), read_auth_required, holder_proof_required (F15), private_group_read_auth.
4. **APK build + install** (client/CLAUDE.md: verify-deps → assembleDebug → arm64 split).
5. **Merge/push** branch → origin/master.

## Session 2 — adversarial review + heaviness audit (added on top)

**Cross-party review (goal 1)** — 4 adversarial agents (relay/organizer/client + wire contract). Relay commit-spend split (T0.6) verdict **IRONCLAD** (every ingress path + both storage backends traced). 6 faults found + fixed + re-verified green (`9d124df`):
- **F-A [HIGH-latent]** relay `keyFingerprints` hashed raw DER while client+organizer hash `sha256(base64(DER))` → the T1.4 drift-detector was decorative (couldn't tell real drift from the constant mismatch) and a schema bump would've bricked the fleet. Relay now hashes the base64 string, reproduces the `CLIENT_C5_FINGERPRINT_CONTRACT.md` vector. ⚠️ enabling drift ENFORCEMENT (relay capability `schema_version`→2) is user-gated, only AFTER this relay deploys.
- **F-B [MED]** `coercePendingWrite` dropped `promotedFeedId` on restart → promoted-edit lost its tag; preserved. **F-C [MED]** `/api/mailbox-policy` wiped `perPurposeMaxDraws`; preserved. **F-D [MED]** `drawTokens`/`unlockContentEpoch` deposited into the wrong account on a mid-draw switch; capture wallet before the await. **F-E [LOW]** `publishWithRetry` had no real per-attempt timeout + socket leak; bounded. **F-F [LOW]** stuck draw marker kept mint secrets forever; 3-day TTL purge.

**First-launch heaviness audit (goal 2)** — `D:\stiq\FIRST_LAUNCH_HEAVINESS_AUDIT_2026-07-19.md`, `perf(launch):` commits `aae93bb`,`986bebe`:
- **#1** `finalize()` loop yields every 6 tokens + first top-up deferred behind `InteractionManager` (kills the worst feed-entry jank). **#2** phase-split init — un-enrolled first launch paints after 2 reads, skips SQLCipher open, migration flags → one `multiGet` (⚠️ reworks cold-start path — device smoke-test before shipping). **#4** `startColdCascade` deferred past first paint. **#5** `GUIDED_AUTO_LADDER` flipped ON (user-facing UX; one-line revert). **#3** self-profile 500→50 + dm-style pagination. **#6** organizer-config readers cached + `checkLimit` cache-bypass fixed + 30079 cold REQ bounded.
- **Deferred (not code / product-level):** #7 `assembleRelease` smoke-test, #8 bundled Tor consensus snapshot + native modexp module, and the note-only #7 items (`pruneSupersededReplaceable` chunking [dead behind `COMPACTION_V2=false`], native-verify CI tripwire, module-scope patterns).

Final state: relay `go test` green; issuer 28/28; client tsc 0 + all suites pass standalone (one load-dependent `RelayClient` timeout flake under 306-suite parallel run, passes 91/91 alone). **17 commits `fdff7ec..HEAD`.**

## ⚠️ Environment
**C: drive is ~99–100% full (hit 0 bytes free mid-run).** It causes flaky 5000ms test timeouts (unrelated to code) and briefly broke npm/tool-capture. Workaround used everywhere: `export TMP=/d/tmp/gotest TEMP=/d/tmp/gotest GOTMPDIR=/d/tmp/gotest` (Go) and TMP→D: for jest. Not cleaned autonomously (risky). **Recommend freeing C: before the APK build** (needs many GB). Go toolchain: `D:/tools/go/bin` (not on PATH).

## T5.2 executed — decrypt everywhere + blind mirror federation (2026-07-29, branch claude/t52-decrypt-everywhere)

Handoff: `HANDOFF_T52_DECRYPT_EVERYWHERE_2026-07-29.md`. All six work items done, plus the two
mirror-federation items the same session added (WI-7/WI-8). **The content_encryption flip is now
unblocked from the client side**; the flip itself + fleet APK distribution stay user-gated.

- **WI-1 (audit):** every `.content` consumer classified; the full manifest lives as the header
  comment of `client/src/blind/sealedEverywhere.test.ts` (zero unclassified rows). Sealable kinds
  (everything through feedSigner→BlindSigner): 1, 30023, 1111 + hybrid kind-1 + pinned notes,
  feed/channel-scope 7, 30351, 31925.
- **WI-2 (gaps closed):** ① `feed/voting.ts reactionValue` resolved (votes would have flatlined to
  0 permanently on flip — the audit's HIGH); ② `channels/reactions.ts` folds resolved (+ insurance
  on group/DM tally); ③ `feed/mediaBlob.ts readMediaBlobPayload` resolved (NIP-44 ciphertext is
  itself base64 — the config.ts LAZY_MEDIA_BLOBS trap, now fixed and its note updated);
  ④ MainScreen author's-note + edit history resolved with a locked placeholder (was the one
  literal ciphertext render; feature still dark behind AUTHOR_NOTE_ENABLED).
- **WI-3 (write chokepoint): NO bypasses.** Every blind-post publish path routes through
  BlindSigner's sealing branch via AppRuntime.feedSigner; queue semantics are flip-safe by
  construction (pendingPosts intents re-sign — and re-decide sealing — at drain time; the signed
  outbox only ever resends identical bytes).
- **WI-4 (late joiners): YES — no flip-blocker.** Issuer retains every past K_E
  (contentEpochKeys.mjs `keys` map, never pruned), the 9026/9027 unlock exchange is
  epoch-parameterized end-to-end, client storage is a per-epoch map, and `noteLockedEpochs`
  auto-unlocks whatever epoch each sealed event names — no join-date gate anywhere. (The
  current-epoch-only redelivery is the PRIVATE-SPACE subsystem, kind 30079 — different scheme,
  untouched by this flip, by design.)
- **WI-5 (enforcement):** `client/src/blind/sealedEverywhere.test.ts` (18 cases): per-surface
  locked/unlocked, ciphertext-never-appears, both comment wire shapes, the private-space
  separator, tampered-seal degradation. Signer gating (incl. the 07-22 un-advertise regression)
  stays pinned in `contentKey.test.ts`; sticky advertisement in `AppRuntime.capsSticky.test.ts`
  (new content_encryption case).
- **WI-7 (mirror-blindness, N>1):** capability authority is the community PRIMARY only
  (`communityStore.relayUrl` → NIP-11; mirrors are never caps-fetched, withholding-promotion never
  re-points the fetch) + per-cid sticky enforcement ⇒ a downed/withholding primary can never
  silently unseal the community, and `MirrorSet.publish` fans ONE identical ciphertext to every
  mirror. Pinned in `MirrorSet.test.ts` ("sealed-content federation") + the capsSticky case.
- **WI-8 (blind mirror provisioning):** `deploy/stiq-up.sh --export-mirror-bundle` (primary) +
  `--attach <bundle>` (fresh box) stands up a mirror relay that is blind by construction — public
  verification keys + enforcement flags + its own onion, no organizer/issuer/epoch keys. Reach
  posture follows the primary via the shared community reach key (members' join codes work
  unchanged). Finishing steps printed for `stiq-org mirror-add` + `mirrors-publish`.
- **Known boundaries (unchanged, documented):** DMs are primary-only (no cross-mirror reconcile);
  npub-bound space writes verify only where the member's binding is known (blind feed content —
  the anti-censorship target — verifies statelessly on every mirror); locked posts are searchable
  by title/tags only.

Flip runbook (now mirror-aware): `token-analysis/CONTENT_ENCRYPTION_FLIP_RUNBOOK.md`.
