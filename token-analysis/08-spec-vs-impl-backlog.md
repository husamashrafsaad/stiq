# 08 — Spec ↔ Implementation Reconciliation + Deferred Backlog

Branch `worktree-token-pathway-analysis` (≡ master @fdff7ec). All paths repo-relative.
Verified against: `TOKENS_EVERYWHERE_SPEC.md`, `MEDIA_TOKENS_CENSORABLE_READS_SPEC.md`,
`TOKEN_SYSTEM_HARDENING_HANDOFF.md`, `BLIND_POSTING_HANDOFF.md`,
`CONTENT_ENCRYPTION_AND_REACH_HANDOFF.md`, `INLINE_MEDIA_POST_FAILURE.md`.

**Headline:** the token system is far MORE built than the older specs claim. The two current specs
(tokens-everywhere, media/censorable-reads-round3) are accurate; the three older handoffs
(content-encryption, blind-posting, token-hardening) are stale and understate what exists. There is
**no single unified token-pathway spec** — the 5 planes were specced across 4 documents that accreted;
tokens-everywhere is the closest thing to a unifying doc (WalletHub + one draw pipeline) but it only
*retrofits* unity, it doesn't supersede the others.

---

## 1. Spec-vs-impl reconciliation table

| # | Feature / claim | Spec source | Status | Evidence (file:line) |
|---|---|---|---|---|
| 1 | Blind feed post (kinds 1/7/1111/1018/1068/1222/1244/30023/30351), throwaway-signed, N-1 holder-proof chain | BLIND_POSTING §1; TOKENS_EVERYWHERE §0 | **DONE** | `client/src/blind/blindSigner.ts:81`; `blindPost.ts` assembleBlindEvent; relay `blindContentKinds` + `handleBlindPost` `relay/internal/policy/membership.go:490,520` |
| 2 | Space-write tokens: channel 1311, group 9/12, h-tagged 7, DM wrap 1059 — all-proofs chain (`len(proofs)==len(tokens)`) | TOKENS_EVERYWHERE §1–3 | **DONE, dark; prod `space_tokens_required` ON** (per MEMORY) | client `spaceWallet.ts`, `spaceProofs.ts:35`; AppRuntime `spaceTokenTagsFor` `AppRuntime.ts:2525`, `dmTokenAttach:2608`; relay `gateSpaceTokens`/`checkAllSpendProofs` `membership.go:875,944`; issuer `signKeyByPurpose['space-write']` `organizer-server.mjs:1570` |
| 3 | Space spend routing by KIND, disjoint from blind set; `spaceContentKinds={42,1311,9,11,12}`+h-7 | TOKENS_EVERYWHERE §2.3 | **DONE — exact match** | `membership.go:206-219` (map is verbatim {42,1311,9,11,12}; h-7 carve-out `:214`) |
| 4 | WalletHub — ONE scheduler sweeps active auxiliary domains (space/media-write), low-water gated, sequential | TOKENS_EVERYWHERE §3.1 | **DONE** | `stockAuxiliaryWallets` `AppRuntime.ts:2409`, `drawForWallet:2450`, batches `SPACE_DRAW_BATCH=50`/`MEDIA_DRAW_BATCH=25`/`AUX_LOW_WATER=10` `:2393-2397` |
| 5 | Media-write (Phase 4d attach): `stiq_dom` tag + dedicated pic/aud write wallet, fall back to post wallet | MEDIA §4d (says **DEFERRED**); TOKENS_EVERYWHERE §3.4 (says **BUILT**) | **DONE, dark** — media spec is STALE | `BlindSigner` mediaRouter `blindSigner.ts:44,124`; `routeMediaToken` `AppRuntime.ts:2628`; relay `PictureWriteIssuerPublicKeys`/`AudioWriteIssuerPublicKeys` `config/config.go:110-111`, advertise gated on `MediaTokensEnabled` `capabilities.go:122` |
| 6 | Media-READ tokens spent on view (unlock a sealed picture/clip) | MEDIA §4d | **ABSENT / DEFERRED** | wallets exist (`mediaWallets.ts:32` picture-read/audio-read) but never spent; `stockAuxiliaryWallets` stocks WRITE only `AppRuntime.ts:2416-2425`; no read-spend site |
| 7 | Censorable reads: read-auth gate (revoke by npub) + reader-auth epoch binding (±1d) | MEDIA §5a; TOKENS_EVERYWHERE §4 | **DONE, dark** | issuer `READ_AUTH`+`READ_PURPOSES` `organizer-server.mjs:249,252`, reader-auth verify+epoch-bind `:1526-1546`, `read_revoked.json` `:239`; relay `ReadAuthRequired` `config.go:227` |
| 8 | Content sealing on write (body under K_E, `['ke',E]`) + read-unlock meter (9026/9027) | CONTENT_ENCRYPTION lever 1; MEDIA §5b | **DONE, dark** | seal `blindSigner.ts:98-105`; `readUnlock.ts`; `unlockContentEpoch` `AppRuntime.ts:2672` (master-gated on `contentEncryption` `:2677`) |
| 9 | Content-epoch DRIVE: organizer counts sealed posts → rotates → publishes `stiq:content-epoch` | CONTENT_ENCRYPTION "REMAINING" (says NOT wired); MEDIA §5b-round3 (says built) | **DONE** — content-encryption handoff STALE | `startContentEpochWatcher` `organizer-server.mjs:3074`, `publishContentEpoch:3030`, `contentEpochWatcher.mjs` (firehose→recordPost); client `ensureWriteEpoch` `AppRuntime.ts:2778` |
| 10 | Locked-body tap UI ("unlock over Tor") | CONTENT_ENCRYPTION "REMAINING" (says none); MEDIA §5b-round3 (says built) | **DONE** — handoff STALE | `onUnlockContent` wired App→MainScreen→FeedList→PostCard (`PostCard.tsx`, `MainScreen.tsx`, `AppShell.tsx`) |
| 11 | Weight-priced tokens (`bytes_per_token`), client↔relay parity | TOKEN_HARDENING §5 "polish" (says `setBytesPerToken` has no prod caller) | **DONE (now wired), dark(0)** — handoff STALE | `setBytesPerToken(caps…bytesPerToken)` `AppRuntime.ts:3284,7792`; relay `weight.go` |
| 12 | Live issuer-key sync `stiq:token-keys` (enrolled members adopt `swk`/media keys post-hoc) | MEMORY @5f91ea0 (recent fix) | **DONE** | `onboarding/tokenKeys.ts:25`; adopted in `applyOrgConfig` `AppRuntime.ts:8684-8693` |
| 13 | Draw reliability: retry across sockets, organizer idempotency, `cap` self-heal | TOKEN_HARDENING §1,§4b | **DONE** | `runTokenDraw` `drawExchange.ts:443`; issuer idempotency `organizer-server.mjs:1559`, cap `:1510,1596` |
| 14 | C5 fail-clean when a domain-sep purpose key is missing (prevents silent mis-blind) | drawExchange comments (recent) | **DONE** | `drawExchange.ts:448-477` (read-gate + write-gate) |
| 15 | Per-space rekey on voluntary LEAVE (9022) closes future-read hole | TOKENS_EVERYWHERE §3.6 | **DONE** | `maybeRekeyOnMemberLeave` `AppRuntime.ts:6379`, owner-only, kick-dedup |
| 16 | Reach: Tor v3 onion client-auth (shared community key) | CONTENT_ENCRYPTION lever 2 | **PARTIAL** | client `tor/onionAuth.ts`, native Android `StiqTorModule.kt`; **iOS `.swift` NOT updated; per-member onion-auth deferred**; enabling = coordinated breaking change |
| 17 | Dashboard activation panel + one-way flip guardrails; deploy wiring (§9b/§9d) | TOKENS_EVERYWHERE §5; MEDIA §6 | **DONE** | issuer `/api/activation` `organizer-server.mjs:2557-2606`; `deploy/stiq-up.sh` §9b key-wire `:1496`, §9d space-tokens `:1641`, content-enc `:1610` |

**Tally: DONE 14 · PARTIAL 2 (#16 reach, #7/#8 count as done-dark) · ABSENT 1 (#6 media-read view-spend).**
(Counting the read/seal cluster #7–#10 as one "censorable-reads" feature = PARTIAL overall, since #6
media-read-on-view + per-media epoch keys are unbuilt.)

---

## 2. Deferred / TODO backlog — ranked by blast radius on draw/spend smoothness

| Rank | Item | Source | Why it hurts (or doesn't) |
|---|---|---|---|
| **1** | **Prod activation flips are the only thing between "built" and "working."** `space_tokens_required` is ON in prod; `content_encryption`/`read_auth_required`/`media_tokens_enabled` remain OFF. Each is a **one-way, fleet-coordinated** flip (locks out clients that predate it). | TOKENS_EVERYWHERE §6; MEDIA §6; `stiq-up.sh:153,166` | Not a code gap — but it's why 40% of the token machinery is inert. The *plan must treat these as sequencing constraints, not backlog to re-build.* A premature flip bricks the fleet. |
| **2** | **Token EXPIRY / per-epoch signing keys** — the reason the spent-set can never be pruned. `postingTTL()` returns **0** (permanent), so the badger spent-set grows unbounded for the relay's life; per-post trial-verify has no epoch tag to bound it. | TOKEN_HARDENING §5 (biggest deferred piece) | **HIGH long-term smoothness:** unbounded disk + O(all-tokens-ever) spent-set; no token ever expires so a hoarded token is replayable forever. TTL infra exists but inert (`membership/store.go:306-310`, `spentset_badger.go:110`). Blocks any "clean up the relay" story. |
| **3** | **Shared draw pool — no per-purpose budget.** All 7 purposes draw against ONE `(credId, epoch)` bucket: `TOKENS_PER_EPOCH=1000/day` + `maxDrawsPerEpoch=16`. | DRIFT: MEDIA §4a specced per-purpose; TOKENS_EVERYWHERE §4 overrode | **MEDIUM:** a heavy media/space user can starve their own *posting* budget from the same 1000/day; the organizer has **no per-domain throttle** (the media spec's "per-media write/read knob" does not exist). Worst-case full stock 100+50+25+25=200 over 4 draws fits, so it's fine today — a scaling ceiling, not a break. |
| **4** | **Media-read spend-on-view + per-media epoch keys.** Media seals under the SINGLE content epoch; a picture-read/audio-read token cannot independently unlock media. | MEDIA §4d; TOKENS_EVERYWHERE §7 | **MEDIUM:** censorship *works* via the single content epoch; this is pricing/granularity refinement. The 4 media-read wallets are plumbed but dead weight until this lands. |
| **5** | **Sealed content only decrypts on the FEED path.** `resolveContent` is called only in `feed.ts toFeedItem`; comments/threads (1111), article body, saved embeds, and search read `event.content` raw → **would render ciphertext** once `content_encryption` flips. | CONTENT_ENCRYPTION "REMAINING" #5–#7 | **HIGH but gated:** invisible today (nothing sealed), but it's a *hard blocker on flip #1's content-encryption step* — flipping before this is done breaks reading everywhere except the feed. Must ship before that flip. |
| 6 | **DM `sendDM` "never reject" vs `spendSpaceTokens` throws.** `dmTokenAttach`→`spendSpaceTokens` throws on genuine exhaustion (`AppRuntime.ts:2558`); MEMORY invariant says sendDM must never reject. Recent fix routed failures to visible+Retry. | MEMORY @5f91ea0 | **MEDIUM (DM UX):** confirm the throw is caught and surfaced as retryable, not an unhandled rejection. Latent if the retry path regresses. |
| 7 | **Read-issuer fingerprint never advertised** — relay `issuer_keys.read` hardcoded `""`; `read` absent from `purposeKeyFingerprints`. | MEDIA §5b ("read is hardcoded empty today") | **LOW-MEDIUM:** the client C5 read-gate keys on `caps.purposeKeyFingerprints.read`; if never advertised, the gate that prevents read-token mis-blind never fires. Harmless while reads are dark; a correctness trip-wire when they aren't. `capabilities.go:108`. |
| 8 | **Per-member onion-auth reach revocation** — reach is one SHARED key; revoking = full rekey (locks everyone out). iOS Tor module not updated. | CONTENT_ENCRYPTION lever 2, §5c | LOW for draw/spend (reach is orthogonal to the token economy). |
| 9 | **Cross-relay spent-set CRDT** — single relay only; a token could double-spend across mirrors. | BLIND_POSTING §1; TOKEN_HARDENING | LOW today, but blocks the federation direction MEMORY is trending toward. |
| 10 | **`bytes_per_token` not dashboard-exposed** (relay-config only, so a normal operator can't turn on weight pricing). `ENROLL_POW_DIFFICULTY=12` hardcoded client-side. | TOKEN_HARDENING §5 | LOW: weight pricing works if configured; just no UI knob. |
| 11 | **kind-9011 npub↔credential binding still published** for blind members — more relay exposure than the pure blind model wants. | BLIND_POSTING §8.4 | LOW: anonymity polish, not a functional break. |

---

## 3. Spec drift (where impl diverged from a spec — latent bug / stale-doc sources)

1. **Per-purpose draw budget → single shared pool (RESOLVED drift).** `MEDIA §4a` explicitly specs
   "bucket **per (credId, purpose, epoch)** so each domain has an independent budget (the organizer's
   per-media write/read knob)." Impl keys the quota by **(credId, epoch) only** — `perCred[ep]`,
   `state.used`/`state.seen` shared across purposes (`organizer-server.mjs:1578,1590,1608`); only the
   *signing key* varies by purpose (`:1563-1572`). `TOKENS_EVERYWHERE §4` deliberately overrode the
   media design ("Quotas: deliberately UNCHANGED — shared pool… no new config knob"). **The later spec
   wins in code, but anyone re-reading the media spec will plan a per-domain knob that was intentionally
   dropped.** Not a bug; a planning trap.

2. **Media 4d: "DEFERRED" (media spec) vs "BUILT" (tokens-everywhere).** The media spec's own header
   still lists 4d attach/spend as *not built*. It **is** built (`routeMediaToken` + BlindSigner
   `mediaRouter` + relay `stiq_dom` routing). **`MEDIA_TOKENS_CENSORABLE_READS_SPEC.md` is stale** —
   reading it standalone re-plans shipped code.

3. **`CONTENT_ENCRYPTION_AND_REACH_HANDOFF.md` is broadly stale.** Its "REMAINING" list claims (a)
   `setContentKeyStorage`/`loadContentKeys` unwired, (b) `recordPost()` never driven, (c) no unlock UI,
   (d) read/posting token budgets bleed. **All four are now resolved** (loadContentKeys wired at
   `AppRuntime.ts:3148`; `contentEpochWatcher.mjs` drives recordPost; unlock UI wired to PostCard;
   read/post separated by domain-sep issuer keys). Do **not** re-plan from this handoff.

4. **Media-read design was superseded, not just deferred.** Media spec: "spend a read token on view to
   get *that media's* epoch key." Tokens-everywhere §7: media folds into the SINGLE content epoch, media-
   read wallets "stay plumbed-dark." The wallets (`mediaWallets.ts`) still exist for the *old* design;
   the *new* design doesn't use them. Latent confusion: 4 wallets drawn-capable but semantically orphaned.

5. **`issuer_keys.read` hardcoded `""` in relay caps** (`capabilities.go:108`) — MEDIA §5b flagged this
   as a to-do ("advertise the read fingerprint too"); still unaddressed. See backlog #7.

6. **No drift in the space wire-contract.** `spaceContentKinds`, the all-proofs count equation
   (`checkAllSpendProofs` `membership.go:944-965`), tag order (`spaceProofs.ts:35`), purpose string
   `space-write`, join field `swk`, config `space_write_issuer_public_keys` all match TOKENS_EVERYWHERE
   §1–2 byte-for-byte. This plane is clean.

---

## 4. Cross-cutting notes for the synthesizer

- **ADOPT as already-built (do NOT re-plan):** the entire space-write plane (#2), WalletHub (#4),
  media-write attach (#5), content sealing + read-unlock meter + epoch drive + unlock UI (#7–#10),
  weight-pricing wiring (#11), live `stiq:token-keys` sync (#12), draw reliability + cap self-heal (#13),
  C5 fail-clean (#14), leave-rekey (#15). Every older-handoff "REMAINING" list is stale — verify against
  code, not the handoff text.

- **The real backlog for a *smooth* token system is short and mostly operational, not code:**
  1. Sequence the activation flips (backlog #1) — these are the gate, and they're one-way.
  2. Before the `content_encryption` flip specifically, finish the **non-feed decrypt paths** (backlog
     #5) or reading breaks outside the feed.
  3. **Token expiry / per-epoch keys** (backlog #2) is the only *structural* long-term gap — nothing
     prunes, ever. If "smooth" includes "runs for months without the spent-set ballooning," this is the
     one net-new build worth planning.

- **Single-source-of-truth to watch:** there is **no unified token-pathway spec**; 5 planes live in 4
  docs. The domain-separation invariant (one RSA issuer key per purpose = the ONLY thing keeping domains
  from bleeding) is enforced structurally but documented only in prose scattered across specs. A short
  unifying "token planes" doc (the TOKENS_EVERYWHERE §0 table is the seed) would stop the accretion.

- **One specced invariant the code deliberately violates** — per-purpose draw budgets (drift #1). If the
  plan wants per-domain rate control (e.g. throttle media without throttling posts), that knob must be
  *built*, it is not merely disabled.

- **Confirm, don't assume, two trip-wires:** DM throw-vs-never-reject (backlog #6) and the unadvertised
  read fingerprint (backlog #7). Both are dormant under current flags but activate exactly when the
  corresponding flip happens.
