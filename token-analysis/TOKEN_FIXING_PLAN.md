# STIQ Token Pathway — Surgical Fixing Plan (rev 2, post-Fable)

**Branch:** `worktree-token-pathway-analysis` @ fdff7ec
**Companion:** `TOKEN_PATHWAY_ANALYSIS.md` (findings F1–F18), `01..08-*.md` (per-lens detail).
**Rev 2 changelog:** hardened against the Fable adversarial pass — F1 confirmed real & broadened to the post domain (B1); text-only channel + channel-edit paths added (B2); Wire Contract pinned to the *actual* NIP-11 shape + stale-detect made rotation-safe (B3); per-purpose quota hardened against the multiplication hole (B4); Phase-4/5 interleave struck (B5); DM/ctor jargon path assigned (B6); all path errors corrected; retry-semantics, marker fields, read-fingerprint provenance, reaction paths pinned.
**Goal:** one purpose-indexed token primitive so enabling/rotating any of the 8 domains is a config row, not a latent swk bug — after first stopping the prod-live token-loss/silent-drop bugs.

---

## Execution model (collision-safe agent orchestration)

Three workstreams, partitioned by **disjoint file tree** so owning agents never edit the same file:

| WS | Owns (exclusive) | Verify command | Agent |
|---|---|---|---|
| **WS-R** | `relay/**` (Go) | `cd relay && go build ./... && go test ./...` | Sonnet-high (T0.6, T3.2 → **Opus**) |
| **WS-O** | `issuer/**` (Node .mjs) | `cd issuer && node --test` | Sonnet-high |
| **WS-C** | `client/**` (TS/RN) | `cd client && npm run typecheck && npm test && npm run lint` | Sonnet-high |

**Rules:**
1. WS-R ∥ WS-O ∥ WS-C run **in parallel per phase** (disjoint trees → no cross-tree collision).
2. **`client/src/app/AppRuntime.ts` is single-owned within WS-C, per phase.** Every task that edits it in a phase goes through **one** WS-C agent, sequentially. A second WS-C agent may run in parallel **only** on client files that the AppRuntime agent does not touch that phase.
3. **No two "phases" run concurrently for WS-C** (single-ownership is defined per phase; overlapping phases = two owners of AppRuntime/wallet.ts). Phases 0→1→2→3 are strictly ordered for WS-C. WS-R/WS-O phases may pipeline only where their task lists are file-disjoint across phases.
4. All three implement to the **Wire Contract (Appendix A)** — the only cross-tree coupling is runtime; Appendix A is what makes the parallel work cohere. Deviating from it silently is the swk failure mode.
5. Every task ends **green** on its workstream's verify command before the phase closes. Worktrees lack `client/node_modules` — junction the main checkout's in first (`client/CLAUDE.md`; never `npm install` in a worktree; run `npm run verify-deps` if the tree is touched).
6. **Fix shapes are pinned** where Fable found a wrong turn (T0.6 commit-hook, T1.4 set-membership, T2.1 closed-set) — do not "improve" them without re-review.

**User-gated items (deploys, flag flips, merges) are NEVER executed autonomously** — final section.

---

## PHASE 0 — Stop prod-live token loss & silent drops (space_tokens ON today)

Client-side except T0.6 (relay). **Retry invariant for all of Phase 0 (split per Fable round-2 NEW-1 — the two cases are opposite):**
- **Relay-reject retry** (the event WAS signed, tokens attached, and — post-T0.6 — the tokens are *unspent* because a later hook rejected before commit): re-send the *same already-signed event* via the durable outbox `retry()` path (`retryDm:7614-7616`). Never re-sign — that would burn a fresh batch (no un-spend; `wallet.ts:256-289` is destructive).
- **Exhaustion retry** (the sign THREW; `spendMany` is all-or-nothing so **nothing was burned** — `wallet.ts:273-289`): there is no signed event to resend. Recovery **re-signs by design** via `drainPendingPosts → signPendingWrite` (`AppRuntime.ts:9754`), which burns nothing new and reuses already-minted blobs (`dropMintedBlobs` only runs in the non-durable branch, `:9466-9475`).
Every task below states which case it builds on.

### T0.1 — Recognizable, calm exhaustion error across all space senders  ·  WS-C  ·  fixes F2, most of F4, B6
- **Files:** `client/src/app/AppRuntime.ts:2558` (`spendSpaceTokens`), `2530` (`spaceTokenTagsFor` pre-sign hook), `7530` (`sendDM` catch-all); `client/src/blind/blindSigner.ts:47-52` (`BlindTokensExhausted` class).
- **Changes:**
  1. `BlindTokensExhausted` currently takes **zero** ctor args and hardcodes the message *"no posting tokens left — draw more before posting"* (`blindSigner.ts:47-52`). Make the purpose arg **optional** (`constructor(purpose?: Purpose)`) so the ~20 existing `new BlindTokensExhausted()` sites keep compiling, and make the default message **calm/non-jargon** (no "tokens"/"draw"). This single change also fixes B6 (the DM surface, which pipes `err.message` raw at `:7530`).
  2. `spendSpaceTokens` (`:2558`): `throw new BlindTokensExhausted('space-write')` instead of the plain `Error`. Now `signPendingWrite`'s durable branch (`:9457`) catches it → placeholder kept `failed` + queued for `drainPendingPosts`; and `App.tsx runWrite` (name-based check `:3171/:3197`) reframes it → no raw string reaches the UI.
- **Verify:** every caller of `spendSpaceTokens` handles `BlindTokensExhausted` durably; `sendDM` still **never rejects** (its catch-all `:7524-7533` already guarantees this — confirm unbroken, incl. `inviteToSpace` concurrent fan-out `:6769-6775`); no user-facing string contains "token"/"allowance"/"draw".

### T0.2 — Text-only channel broadcast + channel edit get the durable path  ·  WS-C  ·  fixes F2 remainder (B2)
- **Files:** `client/src/app/AppRuntime.ts:5881-5892` (`postToChannel`), `5905-5919` (`postToChannelWithBlobs`, the durable pipeline), `5922-5927` (`editChannelMessage`).
- **Problem (Fable B2):** a text-only 1311 broadcast routes through the durable `PendingWrite` pipeline **only when it mints media blobs** (`:5885`); text-only goes `identity.sign → publishOptimistic` directly — no placeholder, nothing in `pendingPosts`, so T0.1's error type alone can't save it. `editChannelMessage` has no catch/placeholder either.
- **Change:** route **all** channel broadcasts (text-only included) and channel edits through the `'channel'` intent path so they get an optimistic placeholder + the durable exhaustion catch. Fable round 2 confirmed the **no-blob broadcast** path is byte-identical (`mintMediaBlobs` no-ops without media `:9380-9384`, `publishOptimistic(event, [])` unchanged `:9431-9432`, `renderPlaceholder` kind-agnostic `:9094-9106`, channel intents skip `recordOwnPostOrder` so created_at is unfuzzed `:5914-5916`). **The channel EDIT is not free (Fable B2):** the `PendingWrite` union (`AppRuntime.ts:897`) has **no edit variant** — add one (originalId + a `buildChannelMessageEdit` branch in `signPendingEvent`). Retry case = **relay-reject** (same-event) for a rejected send, **exhaustion** (re-sign) for a wallet-empty send.
- **Stale-comment/test cleanup (Fable B2 — rev 1 had this as its own task; do not drop it):** update the four comment blocks that still encode the now-false "a broadcast's own signature can't exhaust tokens" (`AppRuntime.ts:864-877`, `885-896` [also claims "Group writes and DMs still can't"], `9349-9355`, `9486-9492`) and the stale test comment (`mediaBlobPublish.channel.test.ts:457-460`).
- **Verify:** test: text-only channel broadcast during in-flight draw shows a placeholder; on exhaustion → `failed`+Retry, content preserved, present in `pendingPosts`; channel edit likewise (via the new union variant).

### T0.3 — Group sends get optimistic placeholder + durable try/catch  ·  WS-C  ·  fixes F3 (part 1)
- **Files:** `client/src/app/AppRuntime.ts:7017-7057` (`postToGroup`/`editGroupMessage`/`replyToGroupMessage`).
- **Change:** mirror the (now-uniform) channel path — optimistic placeholder before the Tor draw; try/catch around the spend; on `BlindTokensExhausted` keep placeholder `failed` + queue for auto-recovery (exhaustion retry = re-sign via `drainPendingPosts`); on relay-reject use same-event outbox retry. Non-exhaustion errors fail **visibly**, never silent. **Extend the `PendingWrite` union (`AppRuntime.ts:897`) with the three group variants** (post/edit/reply) + their `drainPendingPosts`/persistence handling (Fable B2 — the union has no group variants today).
- **Owns the `awaitingSign` reason slot (moved here from T0.5 per Fable NEW-2 — it edits `AppRuntime.ts:1038` + snapshot plumbing, so it must be this agent, not the mapper agent):** give `awaitingSign` (currently `Map<string,'sending'|'failed'>`) a calm reason slot so feed/comment exhaustion failures show a reason, not bare "failed" (07-#6).
- **Verify:** test: group message shows pending placeholder; exhaustion → `failed`+Retry, preserved; success resolves; `awaitingSign` failures carry a reason.

### T0.4 — Wire GroupView retry affordance  ·  WS-C  ·  fixes F3 (part 2)
- **File:** `client/src/channels/components/GroupView.tsx:501-531` (corrected path).
- **Change:** bind the already-threaded `reason`/`onRetry`/`onCancel` to real `Pressable`s (copy `DmBubble`). `onRetry` must invoke the same-event outbox retry. Rejected group message shows ✕ + reason + Retry.
- **Verify:** RTL test: rejected group bubble renders a pressable Retry that invokes `onRetry`.

### T0.5 — Calm the reason mappers (BOTH of them)  ·  WS-C  ·  fixes F4 remainder (NB-2)
- **Files (all non-AppRuntime → the second WS-C agent; both diverged copies — parallel-dev trap):** `client/src/nostr/rejection.ts` **and** `client/src/feed/rejectionMessages.ts`; `client/App.tsx runWrite` (~3372). **The `awaitingSign` reason slot is NOT here — it edits `AppRuntime.ts:1038` and is owned by the T0.3 agent (Fable NEW-2).**
- **Change:** add a `space_token_required` case to **both** mappers; audit `runWrite` for any remaining raw token string.
- **Verify:** grep test: no user-facing string contains "token"/"allowance"; both mappers return the same calm copy for `space_token_required`/`token_invalid`/`token_required`.

### T0.6 — Commit-spend as the FINAL reject hook (VERIFY-then-fix)  ·  WS-R  ·  **Opus**  ·  fixes F1
- **Files:** `relay/internal/relayapp/relay.go:180,386-401`; `relay/internal/policy/membership.go:490,523,569,577,700,872-874,927`; `relay/internal/policy/organizer.go:372-449`; `relay/internal/ratelimit/ratelimit.go:216-226,544-548`; `relay/internal/policy/groups.go:124-166`; `relay/internal/membership/store.go:287-296` (corrected path).
- **F1 is CONFIRMED real (Fable trace)** on **two** spend sites — space (`membership.go:927`) and post/media (`membership.go:700`) — burned before four post-spend reject surfaces (same-hook `admitAttributed`; organizer hook pos 4; ratelimit pos 5; group pos 6). Step 1 is now enumeration, not go/no-go.
- **Step 1 (enumerate, mandatory):** list every reject that can fire after each spend site (the four above; confirm blind-post is ratelimit-exempt but **not** organizer-hook-exempt via `organizer.go:372`). Write the table into the task output.
- **Step 2 (fix — pinned shape):** split each `gate*` into **verify** (signature/domain/holder-proof/nullifier-check — no commit) run in the membership hook, and **commit-spend** run as the **last `RejectEvent` hook** (after group). Rationale (do not substitute an accept/StoreEvent-hook commit): khatru runs `db.SaveEvent` as the first StoreEvent hook (`relay.go:180`), so an accept-side commit either can't reject or yields stored-but-unpaid / paid-but-unstored divergence. A final-RejectEvent commit preserves double-spend authority: two concurrent events sharing a token both pass verify, then **serialize at commit** — the loser gets `ErrTokenSpent` → rejected; same-event re-commit is idempotent by eventID (`store.go:287-296`). Must stay atomic per event. **Fable round 2 verified this against khatru v0.19.1:** hooks run sequentially with first-reject short-circuit (`adding.go:26-34`), no ingress stores an event without traversing the full chain (websocket, ephemeral, and the kind-5 event itself all run it; the only bypass is relay-signed tokenless 39000-39005 group state), and storage happens only after the whole chain passes — so the second same-token event is rejected pre-store. State the invariant as "committed only after all reject **hooks** pass." **Two pre-existing, non-blocking caveats to document (T0.6 narrows both, widens neither):** (a) khatru's post-hook deleted-by-ID check (`adding.go:36-51`) — only self-inflicted via a same-author pre-published kind-5; (b) a StoreEvent failure after commit = paid-but-unstored, identical to today's hook-3 spend.
- **Verify:** `go test ./...`; new tests: (a) a valid token is NOT consumed when ratelimit / group / organizer / admitAttributed rejects the event, for both space and post kinds; (b) two concurrent same-token distinct events → exactly one stored, one `ErrTokenSpent`; (c) same-event retry → idempotent, not double-charged.

**Phase 0 exit:** feed/channel(text+media+edit)/group/DM all show a visible, reasoned, retryable (same-event) failure with content preserved on exhaustion; no raw token strings reach users; F1 closed on both domains. **Explicitly out of scope, stated (NB-9):** reactions (`signOptimisticWrite:9790-9794`, `reactToDM:7567-7571`) still fail silently on exhaustion — accepted as by-design for now (a reaction is low-value, no draft to lose); revisit in T4.3. Client green (tsc+jest+lint); relay green (go test).

---

## PHASE 1 — Generalize the swk hardening (no domain can repeat the incident)

Parallel WS-R ∥ WS-O ∥ WS-C, all honoring Appendix A.

### T1.1 — Table-driven relay hot-reload for ALL issuer key sets  ·  WS-R  ·  fixes F5
- **Files:** `relay/internal/relayapp/relay.go:55-92` (`Reloader.Apply`); `relay/internal/policy/membership.go:238-260` (add mutex-guarded `Update*` setters for posting/picture-write/audio-write/binding, matching `UpdateSpaceWriteIssuers`).
- **Change:** replace the single `UpdateSpaceWriteIssuers` call with a loop over a `map[purpose]*issuerState`; on SIGHUP re-parse config and update **every** issuer key set under one mutex. No key set may remain construction-only.
- **Verify:** test: mutate each domain's key in config → SIGHUP → enforcement path uses the new key.

### T1.2 — Capabilities test: advertised == enforced, per domain  ·  WS-R  ·  regression guard (F5/F6)
- **Files:** `relay/internal/relayapp/capabilities_test.go`; `capabilities.go:88-129`.
- **Change:** for **every** advertised relay-enforced domain (`enroll`, `posting`, `binding`, `space_write`, + new `picture`/`audio` from T1.3), assert `issuer_key_fingerprints.<domain>` equals the fingerprint set of the actually-enforced key set, at construction **and** after SIGHUP. (Read is organizer-enforced — see T1.3/NB-6 for its separate test.)

### T1.3 — Emit a fingerprint for every gated domain (incl. media & read)  ·  WS-R + WS-O  ·  enables F6
- **Files (WS-R):** `relay/internal/config/config.go` (+ media issuer fingerprints in the NIP-11 map; the relay already holds picture/audio issuers — expose their fingerprints); `capabilities.go:89-98,153-164`.
- **Files (WS-O):** the organizer must be the source of the **read** fingerprint (read is organizer-verified, `organizer-server.mjs:1520-1547`): `writeRelayConfig` (`organizer-server.mjs:2603`) / activation panel syncs the organizer's actual `readKey` fingerprint into a relay-config field so `capabilities.go` can echo it. **This provenance is assigned to WS-O (NB-6)** — without it, a hand-copied wrong read fingerprint + T1.4's gate would block all read draws when content_encryption flips.
- **Change:** `issuer_key_fingerprints` gains `picture`, `audio`, `read` alongside `enroll`/`posting`/`binding`/`space_write`. Values keep the existing shape (Appendix A).
- **EXECUTION SEQUENCING (rev 2 note):** the **read** leg (organizer→relay config sync of the `readKey` fingerprint) is **deferred to Phase 5 (T5.2, content_encryption prep)** — `read` is organizer-verified and OFF in prod, and its cross-tree config coupling is the only risky parallel-tree dependency in Phase 1. Phase-1 T1.3 covers **media (picture/audio) only**, which the relay already holds issuers for → pure WS-R, no WS-O coupling. T1.4's client drift map likewise covers only the relay-advertised domains this phase (enroll/posting/binding/space_write/picture/audio); `read` joins when its leg lands.

### T1.4 — Client drift map: all domains, over fingerprint SETS, rotation-safe  ·  WS-C  ·  fixes F6 (hardened per B3)
- **Files:** `client/src/nostr/capabilities.ts:82-86,253-258,358-369` (`purposeKeyFingerprints` → full per-domain map incl. `spaceWrite`, media, `read`, **widened to `string[]` per domain**; apply `normFingerprint` **per array entry** — it currently returns only entry[0] at `:254`, so set-membership requires normalizing each); `client/src/app/AppRuntime.ts:3194-3232` (C5 detector).
- **Change (pinned shape — Fable B3):** the relay advertises each domain as an **array** of `"sha256:"+hex(SPKI)` (rotations overlap intentionally, and T3.2 adds more overlap). The client wallet key is **stale iff its truncated fingerprint prefix-matches NONE of the advertised array entries** — never "differs from entry[0]". A first-entry-equality check would hard-block every client mid-rotation, **recreating the swk incident from inside its own fix.** On stale: fail-clean "mis-provisioned" + trigger re-sync from `stiq:token-keys` (do not hard-brick). `enroll`/`binding` are advertised and join the map **read-only** (drift-observed, not draw-gated — NB-7).
- **Verify:** test: (a) a wallet key matching a non-first array entry is NOT flagged stale (rotation overlap); (b) a wallet key matching no entry IS flagged and blocks mis-blinding; (c) mismatch triggers re-sync, not a permanent brick.

### T1.5 — Draw-time mis-blind guard for ALL write purposes (incl. post)  ·  WS-C  ·  fixes F7
- **Files:** `client/src/blind/drawExchange.ts:471` (`hasDomainSepKeys` write-gate), `329` (purpose on the wire); `drawExchange.test.ts`.
- **Change:** extend the gate so `post` (and picture/audio-write) fail clean when their purpose key is missing/mismatched under domain-sep, instead of falling back to the enroll key. Add the missing `space-write` **and** new `post` test cases.
- **Verify:** domain-sep on + missing `pk` → clean "mis-provisioned", never a blind under the wrong key.

### T1.6 — `publishTokenKeys()` reliable + observable  ·  WS-O  ·  fixes F8
- **Files:** `issuer/organizer-nostr.mjs:173-183`; `issuer/organizer-server.mjs:2609-2610` (call sites) **and `:3054-3068` (definition — NB-1)**.
- **Change:** `await` the publish; retry with capped backoff until the relay OK frame confirms; publish on startup **and** every `/api/activation`, for **all** purposes; surface success/failure to the dashboard (status line + log).
- **Verify:** test: publish retries on failure and reports terminal status.

**Phase 1 exit:** the post-swk hardening table (Analysis Part 0) is ✅ across post / picture-write / audio-write / space-write; drift-detect is rotation-safe. No dark-flag flip or key rotation can brick a domain. All three green.

---

## PHASE 2 — Per-purpose draw budget (smoothness with >1 domain)

### T2.1 — Partition organizer draw accounting by purpose (hardened per B4)  ·  WS-O  ·  fixes F9
- **Files:** `issuer/organizer-server.mjs:1572` (`signKeyByPurpose[payload.purpose] || postKey.priv`), `1578-1608` (draw state), persisted `draws.json` shape; `issuer/draw_concurrency_test.mjs`, `draw_idempotency_test.mjs`.
- **Change:** key `state.used`/`state.seen`/request-count by `(credId, epoch, purpose)`. **Hardening (Fable B4):** the signer falls back to the post key for any unknown/absent purpose, so a raw-`payload.purpose` bucket key lets an attacker mint a fresh `TOKENS_PER_EPOCH` of valid **post** tokens per invented string. **Validate `purpose` against the closed 7-value set** (`post,read,picture-write,picture-read,audio-write,audio-read,space-write`); reject unknown; fold absent → `post`. Migrate the persisted `draws.json` so a mid-epoch deploy doesn't reset accounting. `reqHash` dedup moves into the per-purpose bucket cleanly (a retry replays the identical payload).
- **Second hole — PINNED GATE (Fable round 2 B4, still-open):** with `TOKEN_DOMAIN_SEP` **off** (env-gated, default off — `organizer-server.mjs:1372`), all 7 purpose keys alias the same `privateKey` (`:1426-1447` — `postKey`/`readKey`/`picWriteKey`/… all `= {priv: privateKey}` until the `if (TOKEN_DOMAIN_SEP)` block re-mints them). So 7 *valid* closed-set purposes × `TOKENS_PER_EPOCH` = a **7× budget of interchangeable, relay-valid post tokens** — the closed-set check does NOT catch this. **Fix:** partition by purpose **only when `TOKEN_DOMAIN_SEP` is on**; otherwise keep the single shared `(credId,epoch)` bucket. Equivalently and more robustly: **key each bucket by the *resolved signing-key identity*** (e.g. a fingerprint of the selected priv key), not by the raw purpose string — then aliased purposes automatically share one bucket. Do not improvise past this shape (rule 6).
- **Policy note (NB-8):** per-purpose quotas that sum above the old shared 1000/epoch **change the economy** — surface the chosen numbers to the user as a gated decision, don't pick silently.
- **Verify:** exhausting `post` does not affect `space-write`; unknown purpose rejected (no post-token mint); per-purpose caps independent; idempotent retries still dedupe within a bucket; migration preserves mid-epoch counts; **domain-sep OFF + all 7 purposes → ONE shared budget (no 7× multiplication).**
- **WS-C check (no edit expected):** confirm client refill assumes per-domain independence (it does — 04).

**Phase 2 exit:** enabling a domain adds capacity, not competition; the misattributed brick is gone; the quota-multiplication hole is closed.

---

## PHASE 3 — Durability & lifecycle

### T3.1 — Durable draw staging (no paid-but-lost batches)  ·  WS-C  ·  fixes F10
- **Files:** `client/src/blind/wallet.ts:242-250` (`add`/`persist`); `client/src/blind/drawExchange.ts` (mailbox round-trip); a durable pending-deposit record.
- **Change:** before the mailbox round-trip, persist a durable "draw-in-flight" marker; on response reconcile + persist atomically; on cold start resume/replay from the relay (the engine already supports relay-replay recovery). **Marker must include everything finalize() needs (Fable NB-4):** `credId, epoch, purpose, reqHash`, the **reply-key secret**, and the **per-token blinding/unblinding secrets** — not just `blinds`; without the secrets the replayed signed batch can't be decrypted/finalized.
- **Verify:** test: kill between response and persist → batch recovered on next start (or provably not charged).

### T3.2 — Token expiry / per-epoch signing keys → bounded spent-set  ·  WS-R + WS-O  ·  **Opus**  ·  fixes F11
- **Files:** `relay/internal/membership/store.go:287-310` (corrected path; `postingTTL`); organizer signing-key epoch rotation (`issuer/contentEpochKeys.mjs` pattern); config.
- **Change (design-note FIRST, then first safe increment):** introduce a token validity epoch so the relay can TTL-prune the spent-set. The design note must cover: in-flight tokens surviving a rotation (**this is why T1.4 compares against fingerprint SETS** — the overlap window), downgrade-attack resistance (can't force an old/weak epoch), and client wallet epoch-awareness. Implement the first safe increment (bounded spent-set, generous TTL tied to the signing epoch). Do not weaken double-spend within an epoch.
- **Verify:** expired token rejected; entries past TTL pruned; no in-epoch double-spend regression.

**Phase 3 exit:** no unrecoverable draw-side loss; spent-set growth bounded.

---

## PHASE 4 — Unify the primitive (durable smoother system)

**Ordering (Fable B5):** Phases 2 and 3 are **hard predecessors** of T4.2/T4.3 — the interleave clause is struck. T4.2 rebuilds wallet+draw+spend (same files as T3.1) and T4.3 rewrites AppRuntime send paths (same file as all of Phase 0/3), so they cannot run concurrently with earlier WS-C phases. T4.1 (contracts) is additive and may land **at a phase boundary** after Phase 1 — not concurrently with an active WS-C phase (rule 3), though in practice it's file-disjoint (contracts + `AppRuntime.ts:2709`) from wallet/drawExchange.

### T4.1 — Single source-of-truth for domains/kinds  ·  WS-C (+ mirror for R/O)  ·  fixes F13
- **Files:** `client/src/contracts/index.ts` (+ `KIND_READ_AUTH=9028` and every purpose/domain string + kind); replace the bare literal `AppRuntime.ts:2709` and the organizer const's client twin. Mirror a constants block for issuer/relay (separate languages) + a test fingerprinting the shared set.
- **Verify:** grep test: no bare `9028`/domain-string literals outside the contracts module.

### T4.2 — Canonical purpose-indexed `TokenPool`  ·  WS-C  ·  structural (design-note first)
- One `TokenPool` (wallet + draw + spend + refill + failure) parameterized by purpose, replacing per-kind hand-rolled variants where behavior is identical. Migrate one domain at a time behind tests.

### T4.3 — One DM-grade failure/retry treatment for all content types  ·  WS-C  ·  structural
- Consolidate feed/channel/group/DM/media (and, now, reactions — closes the Phase-0 by-design carve-out) onto a single durable optimistic-write + visible-reason + same-event-Retry path. Removes the divergence that produced F1/F2/F3.
- **Also fold in `promoteChannelPost`'s second `identity.sign()`** (the in-place "promoted" edit marker) — a third bespoke sign path found during Phase-0 execution that the T0.2 file list didn't cover; it can still throw uncaught once `space_tokens_required` is on. Deferred here (not into Phase 0) to keep Phase 0 within its adversarially-reviewed scope. Same class as F2/F3.

---

## PHASE 5 — Security & observability (additive; flips stay user-gated)

### T5.1 — Wallet/economy status surface  ·  WS-C  ·  fixes F18
- Status screen (`__DEV__`-gated first): `EpochWallet.count()` per purpose, `RelayCapabilities` (advertised domains + fingerprint sets + drift state), recent draw/spend failures. Wire `walletBalance()` (dead today) or replace.

### T5.2 — Non-feed decrypt paths  ·  WS-C  ·  fixes F14 (unblocks content_encryption flip)
- Extend `resolveContent` beyond `feed.ts` to comments, articles, search so nothing renders ciphertext when `content_encryption` flips.

### T5.3 — Dead/incoherent media paths — DECIDE first  ·  WS-C + WS-R  ·  fixes F12 (per NB-5)
- **Decide-first, not fail-clean:** the media-write→post-wallet reroute is a **documented availability design** ("a media draught never blocks posting", `blindSigner.ts:121-123`, `AppRuntime.ts:2625-2627`). Surface the trade (silent per-domain-pricing bypass vs. never-block-posting) as a decision, like its media-read sibling. Then either make it explicit+priced or keep+document. Also decide **wire-or-remove** `picture-read`/`audio-read` (no consumer today).

### T5.4 — Fingerprint-pin live token-keys  ·  WS-C  ·  fixes F16
- `join.ts:94`: pin each live `stiq:token-keys` key to the relay-advertised fingerprint **set** (from T1.3/T1.4), not just length.

### T5.5 — Security notes (no code)  ·  plan
- F15 holder-proof: verify clients emit feed proofs, then a user-gated SIGHUP flip before enabling blind feed. F17 draw-linkability: documented, accepted (bounded to pseudonym profiling); optional future per-draw cred rotation.

---

## USER-GATED — never executed autonomously (surface, don't do)

1. **Prod relay + organizer redeploy** (root@43.98.175.213) — required for T0.6, T1.1–T1.3, T1.6, T2.1, T3.2. Follow `go version -m` identical-deps discipline (memory `stiq-media-tokens-censorable-reads`).
2. **Dark-flag flips** — `media_tokens_enabled`, `content_encryption`, `read_auth_required`, `holder_proof_required`, `private_group_read_auth`; each a fleet-coordinated one-way flip, only after Phase 1 (F5/F6/F7) + the relevant prerequisite (F14 before content_encryption, F15 before blind feed).
3. **Per-purpose quota numbers** (T2.1) — an economy change; user picks the values.
4. **APK build + install** (`client/CLAUDE.md`: `verify-deps` → `assembleDebug` → arm64 split).
5. **Merge/push** `worktree-token-pathway-analysis` → origin/master.

---

## Appendix A — Wire Contract (pinned to actual code — all workstreams implement to THIS)

The only cross-tree coupling. Every string/shape below is what the code emits/parses **today**; deviate and you get the swk failure mode.

**Three distinct vocabularies (do not conflate — Fable B3):**
- **Purpose (client draw / issuer signing key selection):** `enroll, post, read, picture-write, picture-read, audio-write, audio-read, space-write`. On the wire at `drawExchange.ts:329`; issuer selects key at `organizer-server.mjs:1572`.
- **NIP-11 fingerprint keys (relay `issuer_key_fingerprints`, snake_case):** `enroll, posting, binding, space_write` today; T1.3 adds `picture, audio, read`. **Note `posting` ≠ purpose `post`.** (`capabilities.go:89-98,153-164`.)
- **`stiq_dom` media routing values:** `picture, audio` (`membership.go:94-95`).

**Fingerprint shape (exact):** each `issuer_key_fingerprints.<key>` is a **JSON array** of strings `"sha256:" + lowercase_hex(sha256(DER SPKI))`. Client `normFingerprint` (`capabilities.ts:253-258`) strips the `sha256:` prefix and lowercases (today it only reads entry[0], `:254`). The drift compare is `relay.slice(0, client.length) !== client` (`AppRuntime.ts:3201-3202`) — i.e. **the client's 16-hex-truncated wallet fingerprint is the needle and must be a prefix of a relay array entry** (relay is the haystack). **T1.4 tests each wallet key for prefix-membership across the WHOLE advertised array** (normalize per entry; widen the map to `string[]` per domain), **not just entry[0]** — arrays exist so rotations can overlap.

**Key distribution:** kind-30078 `stiq:token-keys` (`TOKEN_KEYS_D_TAG`), carrying all purpose keys; client adopts in `applyOrgConfig`. Read fingerprint provenance = organizer `writeRelayConfig` (T1.3/WS-O).

**Kinds:** `KIND_READ_AUTH=9028`; DM gift-wrap `1059`; space content kinds `{42,1311,9,11,12}` (`membership.go:206`); attributed-space set for ratelimit `{42,1311,9,11,12,1059}` **plus h-tagged kind-`7` reactions** (`ratelimit.go:544-548`, `case 7` with an `h` tag — Fable NEW-3). Centralized in `contracts/index.ts` at T4.1 — **include the kind-7-with-`h` condition, or token-tagged group reactions silently regain the blind-post ratelimit exemption.**

**Client error type:** `BlindTokensExhausted(purpose?)` — purpose **optional** (≈20 existing zero-arg sites), calm default message.

**Relay reject codes → both** `nostr/rejection.ts` **and** `feed/rejectionMessages.ts`: `space_token_required`, `token_invalid`, `token_required`.

**Reject-hook order invariant (post-T0.6):** a token is committed to the spent-set only in the **final** `RejectEvent` hook, after signature/weight/membership-verify/organizer/ratelimit/group have all passed.
