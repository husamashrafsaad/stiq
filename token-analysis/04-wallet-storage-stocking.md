# Lens 04 — Wallet, storage, stocking, balance accounting, lifecycle (all 5 kinds)

Branch `worktree-token-pathway-analysis` @ master `fdff7ec`. Scope: how tokens live on the
device between draw and spend — storage model, refill triggers, stock-out behavior, balance
accounting correctness, expiry, per-account/per-community siloing, crash durability. Cross-refs
lens 01 (draw/mint), lens 02 (spend/verify), lens 08 (spec-vs-impl) where they intersect.

Primary files read: `client/src/blind/wallet.ts`(+`.test.ts`), `spaceWallet.ts`, `mediaWallets.ts`
(+`.test.ts`), `readWallet.ts`(+`.test.ts`), `tokenLifecycle.test.ts`, `blindTokenSource.ts`,
`blindSigner.ts`, `doubleSpend.ts`, `drawExchange.ts`, `readUnlock.ts`, `tokenCost.ts`,
`contracts/index.ts`, `nostr/capabilities.ts`, `nostr/RelayClient.ts`; `client/src/app/AppRuntime.ts`
(wallet/stock/refill/draw/balance sections); `client/App.tsx` (host wiring); `client/src/app/migration.ts`;
`client/src/keys/identity.ts`, `keyRing.ts`; `client/src/nostr/sqliteFactory.ts`;
`relay/internal/membership/store.go` (one cross-check).

---

## 1. How it works today

### 1.1 Storage model

Every wallet is a `SecureStorage`-backed (hardware-backed keystore, never AsyncStorage) instance
of **one class**, `EpochWallet` (`client/src/blind/wallet.ts:133`). A wallet persists exactly three
string items: the held-token array (JSON, base64 fields), the last-drawn epoch, and an issuer-key
fingerprint stamp (`WALLET_ITEM`/`EPOCH_ITEM`/`KEYFP_ITEM`, `wallet.ts:55-57`). A `WalletItemBase`
(`wallet.ts:67-78`) parameterizes those three key names so **six independent token pools** can
share one `SecureStorage` without collision — post (`POST_WALLET_ITEMS`), space-write
(`SPACE_WALLET_ITEMS`, `spaceWallet.ts:30-34`), read (`READ_WALLET_ITEMS`, `readWallet.ts:30-34`),
and four media (`MEDIA_WALLET_ITEMS`, `mediaWallets.ts:47-68`: picture-write/read, audio-write/read).
`SpaceWallet`/`ReadWallet` are trivial subclasses (`spaceWallet.ts:50-54`, `readWallet.ts:49-53`);
`makeMediaWallets()` (`mediaWallets.ts:77-86`) returns a `Map<MediaPurpose, EpochWallet>`. All six
are **structurally identical** — same class, same concurrency model, same API
(`draw`/`add`/`spend`/`spendMany`/`count`/`lastEpoch`/`setKeyFingerprint`/`clear`).

A stored token record (`StoredToken`, `wallet.ts:44-50`) is `{t: base64 token/Q, s: base64 issuer
sig, e: epoch drawn for, k: base64 holder-bound secret q}`. `k` is P3-required: `isStoredToken`
(`wallet.ts:441-450`) filters out any record missing it, so a pre-P3 bearer-token batch reads as
**empty** on hydrate rather than being "repaired" — the clean-cutover discard the header comment
describes (`wallet.ts:22-25`, tested `wallet.test.ts:237-269`).

### 1.2 The concurrency model (why `held` is in-memory-first)

Per the module header (`wallet.ts:1-26`): `add()` fires on every relay connect/sync, `spendMany()`
fires on every write, so the two overlap constantly. The design: hydrate storage **exactly once**
(lazy, single-flight — `hydrated`/`hydrating`, `wallet.ts:147-148,318-348`), keep the FIFO token
list (`held`) in memory as the single source of truth, mutate it **synchronously** (no `await`
between read and write of `held`, so two mutations can never interleave), then persist a snapshot
through a **serialized write chain** (`writeChain`, `enqueue()`, `wallet.ts:152,425-429`) so on-disk
order matches mutation order. `spend()`/`spendMany()` `await` their `persist()` call **before**
returning tokens to the caller (`wallet.ts:263-264,286-288`) — this ordering matters for §1.8.
Proven under a storage that forces reads/writes to interleave (`SlowStorage`, `wallet.test.ts:29-46`,
concurrency test `:156-186`): neither an `add()` nor a `spendMany()` is ever lost. A **miss**
(empty/short in-memory list) triggers one `resyncFromStorage()` re-read (`wallet.ts:260,282-284`)
to pick up a deposit made through a *different* live `EpochWallet` instance bound to the same
storage keys — see cross-cutting note on this in §4.

### 1.3 Refill / stocking logic — per kind

| Kind | Wallet | Draw batch | Proactive trigger(s) | Threshold | On-demand (spend-time) fallback |
|---|---|---|---|---|---|
| Feed post | `this.wallet` | `DRAW_BATCH=100` (`AppRuntime.ts:2308`) | (a) host `maybeDrawTokens()` on relay `onSynced` (`App.tsx:2610-2627`); (b) internal post-spend hook `maybeRefillWallet` (`AppRuntime.ts:2285-2300`) | (a) `WALLET_LOW_WATERMARK=40` (`App.tsx:2091`); (b) `LOW_WATER_REFILL_THRESHOLD=15` (`AppRuntime.ts:2273`) | `feedSigner` catches `BlindTokensExhausted`, calls `drawNow()`, retries sign **once** (`AppRuntime.ts:2256-2264`) |
| Space-write | `this.spaceWallet` | `SPACE_DRAW_BATCH=50` (`:2393`) | `stockAuxiliaryWallets()` sweep on relay `onSynced` only (`App.tsx:2637-2642`) | `AUX_LOW_WATER=10` (`:2397`) | `spendSpaceTokens` draws a fresh 50-batch + retries spend **once** (`:2541-2560`) |
| Picture/audio-write | `this.mediaWallets` | `MEDIA_DRAW_BATCH=25` (`:2395`) | same `stockAuxiliaryWallets()` sweep, gated per-domain on `caps.mediaWriteDomains` (`:2419-2425`) | `AUX_LOW_WATER=10` | **none** — `BlindSigner` silently falls back to the POST wallet with no `stiq_dom` tag on shortage (`blindSigner.ts:124-140`); see Gap #6 |
| Picture/audio-read | `this.mediaWallets` | `MEDIA_DRAW_BATCH=25` (constant exists) | **none wired** — `stockAuxiliaryWallets` stocks WRITE domains only | n/a | **no spend site exists at all** (confirmed also by lens 01 #6 and lens 08 item 6/drift-4: superseded design, wallets orphaned) |
| Content-read | `this.readWallet` | `READ_DRAW_BATCH=25` (`:2649`) | **none — fully lazy**, drawn only when `unlockContentEpoch` finds the wallet empty (`:2696-2743`) | n/a (draw-on-empty) | draws once, then fails the unlock outright if still empty (`:2743`) |
| Weight-priced | n/a | n/a | n/a — not a draw concept | n/a | `tokenCost()` (`tokenCost.ts:70-80`) changes how many tokens **any** of the above spends per event; module-global `_bytesPerToken` set from `caps.enforcedFlags.bytesPerToken` on every `onRelayConnected` (`AppRuntime.ts:3284`) |

The host wiring (`App.tsx:2097-2158`) is the actual entry point behind `AppRuntime.drawTokens`/
`stockAuxiliaryWallets`: it owns a single `drawInFlight` promise so every trigger (connect,
low-water, on-demand) coalesces into one Tor round trip, and a bounded self-rescheduling retry
(`PROACTIVE_RETRY_MS=30s` × `MAX_PROACTIVE_RETRIES=5`, `:2134-2151`) keeps nudging a stalled
proactive draw for up to 2.5 minutes after a connect before giving up "until next connect/
foreground." **There is no periodic background timer anywhere**: no `setInterval` in
`AppRuntime.ts` or the relevant `App.tsx` block, and `background/syncTask.ts` (the periodic
background-sync job) contains zero references to wallet/draw/stock. `RelayClient.onSynced`
(`RelayClient.ts:1532-1535`) fires once per (re)connect (on the initial-backlog EOSE) — so every
proactive channel above is **connect-triggered**, not time-triggered. See Gap #5.

`WalletHub` (the term used in code comments, e.g. `capabilities.ts:68`, and by lens 08) is exactly
`AppRuntime.stockAuxiliaryWallets()` (`AppRuntime.ts:2409-2441`) plus its helper `drawForWallet()`
(`:2450-2487`): one sequential sweep over only the domains the relay's capabilities actually
require, each independently low-water-gated, never parallel (gentler on one Tor circuit).
`_auxStockInFlight` (`:2400`) prevents overlapping sweeps from stacking draws.

### 1.4 Balance accounting / spend semantics

`spend()` (`wallet.ts:256-265`) removes exactly one token FIFO; `spendMany(n)` (`:273-289`) is
**all-or-nothing** — if held tokens `< n` it resyncs once from storage and, if still short,
spends **none** (mirrors the relay's `SpendAllForEvent`, so a partial spend can never strand
tokens on an event the relay will reject for insufficiency). Both `await` their `persist()` before
returning tokens, so the on-disk balance is already decremented by the time a caller has tokens
in hand (§1.2). This is exactly what a caller needs to never double-hand out the same token.

**What does NOT exist anywhere in the client:** any function that credits/restores a token to a
wallet after it was spent. Grepped for `unspend`/`refund`/`restoreToken`/`requeueToken`/`putBack`/
`reclaimToken`/`returnToken` across `client/src` — zero hits outside this report. `doubleSpend.ts`
(`validSpentTokenIds`/`detectDoubleSpends`) is a **read-side** feed-hiding mechanism (which of two
conflicting *already-broadcast* events to hide) — it never touches a wallet. So: **once
`spendMany`/`spend` removes a token from the wallet, it is gone, unconditionally, regardless of
what happens to the event it was attached to** (delivered, relay-rejected for an unrelated reason,
or never sent at all because the process died first). See Gap #1 — this is the single most
consequential finding in this lens, and lens 02 independently found the relay-side mechanism that
makes it bite in production today.

### 1.5 Expiry — correcting the task's "4d" premise

**No token in this system carries a validity/expiry timestamp, client- or (currently)
relay-side.** The per-token `e` field is the **epoch drawn under** (a day-index,
`EPOCH_SECONDS=86_400`, `currentEpoch()`, `contracts/index.ts:414-426`) used only for issuer-
quota bookkeeping at draw time — it is **never read back** to decide whether a held token is
still "fresh": `isStoredToken` only type-checks it exists (`wallet.ts:441-450`), `reconcileKey`
never inspects it (`:364-382`), and `EpochWallet.lastEpoch()` — the only reader of the
wallet-level `epoch` — **has zero callers in production code** (grepped `client/src`; only
`wallet.test.ts`/`readWallet.test.ts` call it). A token drawn under epoch 100 is exactly as
spendable as one drawn under epoch 1 as long as it's unspent and its issuer-key fingerprint
still matches.

I could not find any "4-day media token life" anywhere in the codebase or specs. What actually
exists under that string is **"Phase 4d"** — a project-phase label in
`MEDIA_TOKENS_CENSORABLE_READS_SPEC.md` ("4d. Attach / spend", lines 132-138) for the (still
partly deferred) media auto-draw/attach/spend work — a roman-numeral-style phase index, not a
time span. On the relay side, `postingTTL()` (`relay/internal/membership/store.go:306-310`)
governs how long a **spent-token record** is retained in the double-spend ledger, and it
hardcodes `0` (never pruned) — again nothing to do with a token's own validity window. Lens 08
independently reached the identical conclusion from the spec-reconciliation angle (its backlog
#2: "Token EXPIRY / per-epoch signing keys… `postingTTL()` returns 0… TTL infra exists but
inert" — flagged as the single biggest deferred/unbuilt piece). Two independent reads of the
codebase agreeing on "no expiry exists, and the nearest infra is dormant" is strong corroboration.
Treat "4d = 4 days" in the task brief as a mis-derivation from "Phase 4d"; see Gap #7 for the
forward-looking risk this absence still creates.

### 1.6 Siloing (per-account, per-community)

Wallets are namespaced by **`activeSlotId`** (the identity/key-ring slot), *not* by community id
directly (`rebuildIdentity()`, `AppRuntime.ts:1954-1973`: `new EpochWallet(storage,
this.activeSlotId ?? '')`, and identically for read/media/space). This looks at first glance like
it would let two communities under one account bleed into one wallet — but a `KeySlot` is
**permanently 1:1 bound to a (key, community) pair**: `switchCommunity(cid)` resolves which slot
was last active there and reduces to `switchIdentity(slotId)` (`AppRuntime.ts:7656-7667,
7745-7760`); "multi-community" in STIQ means **multiple slots**, never one slot spanning
communities. Every enrollment mints a fresh slot via `newSlotId()` — a CSPRNG UUIDv4
(`keyRing.ts:42-58`), so slot-id collision/reuse across enrollments is not a realistic path. Two
accounts in the *same* community get two different slot ids (`completeEnrollment()`,
`AppRuntime.ts:8163-8189`), so they never share a token pool either. **Conclusion: slotId-only
namespacing is correct by construction, not an oversight** — the fingerprint-reconciliation
mechanism (`reconcileKey`, `wallet.ts:364-382`, bound in `loadActiveCommunityPolicy`) exists for
the narrower case of an issuer-key **rotation within** one slot/community, not for cross-silo
isolation.

Leave/remove wipes all **21 keys** (7 pools — post/read/space/4×media — × 3 items each) via
`wipePerSlotState()` (`AppRuntime.ts:8061-8121`, wallet section `:8086-8106`), called from both
`removeCommunity` and `removeIdentity` paths. `completeEnrollment()` defensively `clear()`s all
seven wallet instances (the three singletons plus a loop over the four media wallets) under the
brand-new slot before drawing (`:8177-8186`) even though a fresh UUID should already be
collision-free — good defense-in-depth.

**Migration** (`client/src/app/migration.ts`): a pre-silo → per-slot migration
(`migrateToSlots`, `:102-177`) and a second per-cid → per-slot migration (`migrateCidToSlot`,
`:200-262`) both **copy, never move** (`copyIfAbsent`, `:80-84`) — idempotent, so a crash mid-run
just retries next launch with no data loss. `migrateCidToSlot` copies the wallet's three keys
specifically (`:226-231`). Read/media/space wallets have no equivalent legacy per-cid source (they
postdate the per-slot model, per their own "ships dark"/per-slot-only doc comments), so only the
post wallet went through this migration. See Gap #9 for what "copy, never move" leaves behind.

### 1.7 Persistence / durability characteristics

**Draw path** (the one that actually risks *losing a paid-for batch*): `runTokenDraw()`
(lens 01/lens 02 own the network mechanics) resolves with the whole batch already
cryptographically valid — the organizer has already blind-signed it and (per `mailbox.mjs`
dedup-by-reqHash, per lens 01 §1.4) already debited the per-epoch quota for it. The client then
calls `wallet.add(epoch, tokens)` (`wallet.ts:242-250`): every token is pushed into `held`
**synchronously** (the array is already fully resolved, no `await` inside the loop), then **one**
`persist(true)` call writes the whole snapshot to `SecureStorage`. There is **no incremental
checkpoint** — the entire batch (up to 100/50/25 tokens) lives only in the JS heap between
`runTokenDraw` resolving and that single `persist()` completing. If the process is killed in that
window (Android background kill, crash, forced-stop — exactly the kind of event most likely
*during* a multi-second Tor round trip that runs right after a (re)connect, a moment the app is
often still settling into foreground/background state), the whole batch is unrecoverably lost:
the request/reply keypairs (`reqSk`/`replySk`) are freshly `generateSecretKey()`'d per call and
live only in that call's closure (`drawExchange.ts:319-321`) — never persisted — so there is no
way to re-subscribe and replay the organizer's already-stored 9025 after a restart. The member
paid (quota-wise) for tokens they never received. `EpochWallet.draw()` (the per-token-mint loop,
`wallet.ts:220-236`) has the identical single-persist-at-the-end shape but is **not used by any
production call site** — grepped `client/src`, only `tokenLifecycle.test.ts` calls `.draw()`;
every real draw goes through `runTokenDraw()` + `.add()`. See Gap #2.

**Spend path** (materially safer, by contrast): `wallet.spendMany()`'s internal `persist(false)`
is awaited **before** `BlindSigner.sign()` gets the tokens back (`wallet.ts:286-288`), so the
on-disk balance is already decremented by the time the caller starts building the event. The
signed event is then handed to `publishOptimistic()`, which `await this.outbox.add(event,
dependsOn)` — a **durable** outbox write — strictly BEFORE `void this.deliver(event)` fires the
actual network send (`AppRuntime.ts:3386-3391`). So a crash between "tokens spent" and "event
delivered" does **not** waste the spent tokens: the fully-signed event (which already carries the
spent tokens' proofs) survives in the outbox and `onRelayConnected`'s `unsent()` resend loop
(`:3263-3265`) redelivers the SAME event on the next connect — no re-sign, no re-spend. The
draw path has no equivalent staging area; that asymmetry is the crux of Gap #2.

**Two-key persist is not atomic**: `persist()` (`wallet.ts:390-397`) writes the tokens key and
(when requested) the epoch key as two sequential `storage.setItem()` calls inside one enqueued
task — not a single atomic write. A crash between them could leave the epoch value stale relative
to the tokens actually held. Currently inert (§1.5: nothing reads `lastEpoch()`). See Gap #10.

---

## 2. Gaps, bugs, and risks

Numbered by severity. CONFIRMED = traced through actual code with no unverified assumption.
THEORETICAL = the mechanism is real but real-world occurrence/impact is unverified here.

### #1 — Tokens are burned unconditionally at spend time; there is no refund path anywhere — **HIGH, CONFIRMED, PROD-LIVE**
`wallet.ts:256-289` (spend/spendMany) unconditionally, irreversibly decrements the wallet the
moment tokens are handed out — before the caller even knows whether the relay will accept the
resulting event. No code path anywhere restores a token (grep across `client/src`: zero hits for
un-spend/refund/restore/reclaim). This is *architecturally* defensible in isolation (once a token
has left the wallet it may already be on the wire, so "un-spending" it risks a double-spend
race) — but it means **every relay-side rejection unrelated to the token itself still permanently
burns it.**

Lens 02 found the exact live trigger: **F2** — the relay's hook order
(`relay.go:394-401`) runs membership (`gateSpaceTokens`, which spends the token,
`membership.go:927`) **before** the rate-limiter and GroupGuard, and attributed space content is
*not* limiter-exempt. So a member who posts past their per-channel/DM rate window, or whose
message a `GroupGuard` role-check refuses, has their space-write token spent and burned at the
membership gate and the message rejected anyway — confirmed prod-live (`space_tokens_required`
is ON) and pinned by `ratelimit_test.go TestSpaceTokenContentStillRateLimited`. From the wallet
side this is doubly bad: (a) the balance silently drops by one for zero delivered messages, and
(b) there is no distinct reject code the client could act on even if it wanted to credit the
wallet back — lens 02 explicitly recommends inventing one (`[token_spent-but-rejected]`). **Until
that exists, nothing on the client can distinguish "spent and delivered" from "spent and wasted,"
so the wallet's displayed balance silently under-represents what an honest, rate-limit-compliant
member actually has to work with.**

Failure scenario: a member sends 6 messages into a channel inside its rate window (limiter allows
5/window); the 6th spends a space-write token, gets `[rate_limited]`, and that token is gone.
Repeat during any burst (typing fast, a flaky client resending) and the member's space wallet
drains measurably faster than their actual message count — with no error surfaced that connects
"my wallet is low" to "because of rate-limited retries," since (per Gap #4) group-chat sends don't
even get a visible failure UI today.

### #2 — A freshly-drawn batch is lost, unrecoverably, if the app dies between the organizer's response and the ONE persist call — **HIGH, CONFIRMED (code path); occurrence rate THEORETICAL**
`wallet.ts:242-250` (`add()`, the production draw-deposit path — see §1.7). The batch (up to
`DRAW_BATCH=100` tokens) exists only in the JS heap from the moment `runTokenDraw` resolves until
one `await storage.setItem(...)` completes. The organizer has already blind-signed the batch and
debited the shared per-epoch quota (lens 01 §1.1) by the time the client even sees it, so this is
a genuine "paid for, never received" loss with **no recovery path**: the draw's reply keypair is
ephemeral and in-memory-only (`drawExchange.ts:319-321`), never persisted, so there is nothing to
resubscribe to after a restart. Contrast the **spend** path (§1.7), which is well-protected by the
durable Outbox — the draw path has no analogous staging step. Realistic trigger: an Android
low-memory kill or forced-stop landing in the multi-second Tor round-trip window right after a
(re)connect — exactly when `maybeDrawTokens()`/`stockAuxiliaryWallets()` fire (`App.tsx:2610-2642`),
i.e. exactly when the app may still be settling from background/foreground transition. Same shape
for `EpochWallet.draw()` (`:220-236`), though that path is unused in production today.

### #3 — Channel broadcasts silently drop on space-token exhaustion instead of durably queuing — **MEDIUM, CONFIRMED, PROD-LIVE**
`signPendingWrite`'s catch (`AppRuntime.ts:9456-9477`) only durably queues
(`pendingPosts`/`drainPendingPosts` auto-recovery, 'failed'+Retry) when the thrown error is
`instanceof BlindTokensExhausted`. A channel broadcast (`intent.type === 'channel'` →
`this.identity!.sign(...)`, `:9501-9503`) runs the space-write pre-sign hook
(`spaceTokenTagsFor` → `spendSpaceTokens`), which on exhaustion throws a **plain** `Error('out of
space tokens (organizer allowance spent) — message not sent')` (`:2558`) — not
`BlindTokensExhausted`. That falls into the `else` branch (`:9466-9475`): the optimistic
placeholder is unconditionally discarded, `removeRecoveryIntent()` drops it from the durable
queue, and the error is only re-thrown for a one-shot alert. **The message is gone from the UI
with no persistent Retry and no auto-recovery when the space wallet restocks** — unlike an
ordinary feed post (durable Retry) and unlike DMs, which just got a dedicated fix for this exact
class of failure (see `sendDM`'s catch, `:7524-7533`, explicitly commented "the common trigger is
space-token exhaustion once space_tokens_required is on"). This is the same underlying trigger the
DM fix just addressed, left open for channels.

### #4 — Group chat sends have no optimistic placeholder AND no error handling around the space-token spend at all — **MEDIUM, CONFIRMED, PROD-LIVE**
`postToGroup`/`editGroupMessage`/`replyToGroupMessage` (`AppRuntime.ts:7017-7057`) call
`await this.identity.sign(...)` with **zero try/catch**. `identity.sign()`
(`keys/identity.ts:115-123`) runs the `preSignHook` (space-token attach) inline; on exhaustion it
throws the same plain `Error` as #3. There is no `renderPlaceholder()` call before this — unlike
feed/channel writes, group chat never shows an optimistic bubble before signing succeeds — so the
failure is a bare rejected promise with no persisted retry queue entry at all. Whatever UI wraps
this presumably restores the draft and surfaces *some* toast (mirroring the pre-existing
`SPACE_KEY_UNAVAILABLE` fail-closed case at the same call sites, `:7023,7039,7050`), but there is
no automatic recovery — the user must manually resend once the space wallet restocks. Weakest of
the three space-content UX paths (feed=durable Retry, channel=one-shot-alert-then-gone per #3,
group=immediate-reject-no-placeholder).

### #5 — Auxiliary wallets (space/media-write) have no per-spend low-water refill; their only proactive channel may fire once per long session — **MEDIUM, CONFIRMED**
The posting wallet has *two* proactive layers: the host's connect-triggered watermark-40 sweep
AND an internal **post-spend** hook, `maybeRefillWallet` (`AppRuntime.ts:2285-2300`), which fires
after every successful spend and checks the watermark again. Space-write and media-write wallets
have **only** the connect-triggered `stockAuxiliaryWallets()` sweep (watermark 10) — nothing
analogous fires after a space/media spend. Combined with §1.3's finding that there is **no
periodic background timer anywhere** and `RelayClient.onSynced` fires once per (re)connect (not
per reconciliation pass), a single long-lived connected session (Tor now persists across
foreground/background per prior hardening work) may only ever run the auxiliary sweep **once**,
near session start. A burst of channel/group/DM activity later in that same session drains the
space wallet with only the in-line "spend short → draw 50 → retry once" fallback in
`spendSpaceTokens` (`:2541-2560`) carrying it — meaning every ~50th space write pays a Tor
round-trip latency tax in the critical path instead of that draw happening invisibly ahead of
time, and (per #3/#4) a failure during that on-demand draw silently drops the write rather than
queuing it.

**Cross-cutting compounding factor (lens 01 #1/#2):** the organizer's per-epoch draw quota and
16-request cap are **shared across all purposes** (`organizer-server.mjs:1553-1590`, keyed
`(credId, epoch)` only, no purpose dimension). The posting wallet's generous proactive batch
(100 tokens, refilled at watermark 40 and again at 15) can exhaust that shared budget on its own
for an active poster; when `stockAuxiliaryWallets()` then tries to stock the space wallet, the
organizer replies `cap:0`, `runTokenDraw` resolves as a **valid empty draw**
(`drawExchange.ts:533-535`), and `drawForWallet`'s caller only sees "best-effort per domain — a
later sweep retries" (`AppRuntime.ts:2434-2436`) with no distinction from "relay unreachable." A
busy poster can therefore find their space wallet perpetually understocked for a reason that has
nothing to do with space-write itself.

### #6 — Media-write wallet exhaustion has no on-demand redraw; BlindSigner silently reroutes the spend to the post wallet — **MEDIUM, CONFIRMED (dark until `media_write_domains` is advertised)**
`BlindSigner.sign()`'s media routing (`blindSigner.ts:118-140`): when `route.wallet.spendMany()`
returns null (media wallet short), it does **not** attempt a draw-and-retry the way
`spendSpaceTokens` does — it just falls through to spending from `this.wallet` (the POST wallet)
with no `stiq_dom` tag (`:136-140`, explicitly documented as intentional: "posting never breaks").
Consequence for wallet accounting specifically: (a) the organizer's separate per-domain
metering/pricing for media is silently bypassed the instant the picture/audio wallet runs dry —
there is no client-side signal that this happened, no attempt to top up the specific domain that
was short, and no way for the member (or the organizer's dashboard) to see it; (b) it adds
unplanned, unbudgeted load onto the post wallet's own low-water accounting, which was sized
assuming feed-post-only consumption. Should `media_write_domains` ever activate in production
(currently dark), a moderately active media-poster whose picture-write wallet the connect-time
sweep hasn't kept up with would have every subsequent picture silently start costing posting
tokens instead, with zero visibility.

### #7 — No token expiry/staleness mechanism exists anywhere; the epoch fields that could carry one are functionally inert — **LOW today, MEDIUM forward-risk — CONFIRMED absence, THEORETICAL impact**
See §1.5. Corroborated independently by lens 08 (backlog #2: token expiry is "the only
*structural* long-term gap"). Today this costs nothing because nothing on either side enforces a
TTL (relay `postingTTL()==0`). But the wallet has **zero infrastructure** to detect "this token
is stale" — no expiry timestamp, no epoch-based filtering, `lastEpoch()` uncalled in production.
If the relay's dormant TTL knob (or any future per-epoch-key rotation scheme, which lens 08 flags
as "the one net-new build worth planning" for spent-set pruning) is ever switched on, the
client would have no matching mechanism: expired-but-still-held tokens would sit in the wallet
indefinitely, be counted toward `count()`/`walletBalance()`, and only reveal themselves as dead
weight one `[token_invalid]`/`[token_spent]` rejection at a time — silent per-write failures with
no bulk "your wallet needs a refresh" signal, exactly the failure mode the task's framing
anticipated (the premise about media specifically was a misreading of "Phase 4d," but the
underlying category of risk is real and system-wide once epoch-scoped issuer keys land).

### #8 — Read-token unlock burns its one token on ANY failure, including a pure network timeout — **LOW, CONFIRMED by explicit design (currently dormant)**
`unlockContentEpoch()` (`AppRuntime.ts:2672-2767`): `readWallet.spend()` removes the token
(`:2696` or `:2742`) **before** the `runReadUnlock` network round trip; if that round trip
ultimately fails after exhausting its own internal retries (`readUnlock.ts:204-240`), the token is
already gone — the method's own doc comment states this plainly: "A failed unlock consumes the
read token by design… a burned token merely costs one budget unit" (`AppRuntime.ts:2668-2671`).
This is an acknowledged, deliberate trade-off, not an oversight, and it is currently dormant
(`content_encryption` is OFF in prod) — flagged here only because it is the cleanest example in
the codebase of "spend-then-network, no compensating credit," the same pattern underlying #1 but
here explicitly signed off on rather than accidental.

### #9 — Pre-migration per-CID wallet secrets are never wiped, including by the duress/emergency reset — **MEDIUM, CONFIRMED, narrow blast radius**
`migrateCidToSlot()` (`migration.ts:200-262`) copies the legacy per-cid wallet keys
(`walletStorageKeys(cid)`) into the new per-slot namespace — **copy, never move** (§1.6). Nothing
subsequently wipes the `from` keys: (a) the normal per-slot leave/remove wipe,
`wipePerSlotState()`, is keyed by **slot id**, not cid, so it can't reach them; (b) the
comprehensive per-cid cleanup loop inside the duress/emergency reset
(`AppRuntime.ts:8384-8398`) explicitly wipes several *other* legacy per-cid items (event cache,
feed snapshot, phonebooks, migration-leftover outbox/groups/spaces) but **not** the wallet keys —
confirmed by reading `wipeLegacyCidStore` (`nostr/sqliteFactory.ts:155-157`), which only deletes
the SQLCipher event-cache file + key, nothing SecureStorage-string-keyed; (c) `wipeLegacyGlobals()`
(`migration.ts:309-355`) only covers **fixed-name** global keys, not the cid-parameterized wallet
keys. Net effect: any account that existed before the per-slot migration (`migrateCidToSlot`) has
its **original bearer posting-token secrets** (`k` = the spendable holder-bound secret) sitting in
SecureStorage permanently, surviving both a normal "leave this community" and the duress reset
whose own inline comment states the intent is to "leave no trace" (`:8424`). Narrow in practice
(pre-silo installs only, post wallet only — read/space/media wallets postdate the per-slot model
and never had a per-cid legacy form), but a genuine violation of the stated duress guarantee for
whoever it does apply to, and it is live secret material, not inert metadata.

### #10 — Two-key persist (tokens, epoch) is not atomic — **LOW/cosmetic, CONFIRMED present, currently no observable effect**
`persist()` (`wallet.ts:390-397`) issues two sequential `storage.setItem()` calls in one enqueued
task. A crash between them could leave the epoch value stale relative to the tokens actually held.
Zero production impact today because nothing calls `lastEpoch()` outside tests (§1.5) — flagged
only because a future feature that starts trusting `lastEpoch()` (e.g., "skip a redundant draw
already done this epoch") would inherit this narrow inconsistency window for free.

### Verified-sound (explicit non-findings)
- **Siloing is correct by construction** (§1.6): slot-per-(key,community), CSPRNG UUIDs, full
  21-key wipe on leave covering all 7 pools. No cross-account or cross-community token bleed path
  found.
- **Multi-instance concurrency is a real, tested, correctly-handled scenario**, not a residual
  risk: `rebuildIdentity()` constructs a **brand-new** `EpochWallet` object on every call
  (`AppRuntime.ts:1954-1973`); if a stale reference from before a redundant rebuild were still
  alive, two live objects would share the same storage keys. `wallet.ts`'s "sibling instance"
  language (`:258-259,278-281,399-406`) and the dedicated `SlowStorage` interleaving test
  (`wallet.test.ts:156-186`) show this is designed-for and verified, not accidental.
- **FIFO + all-or-nothing spend semantics are sound**: `spendMany`'s all-or-none behavior mirrors
  the relay's `SpendAllForEvent` exactly, so a partial client-side spend can never strand tokens on
  an under-funded event.
- **`draw()`'s per-token-mint variant is dead code in production** (only exercised by
  `tokenLifecycle.test.ts`) — its identical single-persist-at-the-end shape (same risk class as
  Gap #2) is currently theoretical-only for that specific function.

---

## 3. Better practices / smoother-system recommendations

1. **(Highest leverage — closes #1 and #2 together) Give the draw path a durable staging step
   mirroring the outbox's spend-path protection.** Concretely: before calling `wallet.add()`,
   write the freshly-unblinded batch to a small durable "pending deposit" record keyed by the
   draw's own reqHash-equivalent (or just persist incrementally, batch-of-N at a time, inside
   `add()`'s loop rather than one `persist()` at the very end) — so a kill mid-deposit loses at
   most a few tokens, not the whole batch, and ideally loses none. This is the single highest-value
   fix in this lens: it is the only unrecoverable "paid for, never received" case found.
2. **Adopt lens 02's proposed `[token_spent-but-rejected]` reject code, and use it.** Once the
   relay can distinguish "your token was valid but the event failed for an unrelated reason" from
   an ordinary rejection, have the client credit a *replacement* draw (not literally the same
   token — that would risk a double-spend race) proportional to tokens burned this way, or at
   minimum surface accurate "you lost N tokens to rate-limiting" telemetry so the low-water
   thresholds can be tuned against real burn rate, not just message count.
3. **Give channel broadcasts and group-chat sends the same durable-Retry treatment feed posts and
   (now) DMs have (closes #3, #4).** Either have `spendSpaceTokens` throw `BlindTokensExhausted`
   (or a shared exhaustion base class `signPendingWrite` already special-cases) instead of a
   plain `Error`, or add an explicit `catch` in `postToGroup`/`editGroupMessage`/
   `replyToGroupMessage` that renders a placeholder first and queues a retry entry on exhaustion,
   matching `sendDM`'s recent fix.
4. **Add a per-spend low-water hook for the auxiliary wallets, mirroring `maybeRefillWallet`
   (closes #5).** A one-line addition in `spendSpaceTokens`/media routing: after a successful
   spend, fire-and-forget check `count() < AUX_LOW_WATER` and kick `drawForWallet` in the
   background, exactly like the posting wallet already does. Removes the dependency on a single
   connect-time sweep for the lifetime of a long session.
5. **Give media-write an on-demand draw-and-retry before falling back to the post wallet (closes
   #6).** One extra branch in `BlindSigner.sign()`'s media-routing block: on a media-wallet
   shortage, attempt one background draw for that specific domain (mirroring
   `spendSpaceTokens`'s pattern) before silently rerouting to the post wallet.
6. **Partition the organizer's per-epoch quota/request-cap by purpose (lens 01 #1/#2), from the
   wallet lens' own vantage point this is what makes #5's fix actually reliable** — otherwise a
   busy poster's own posting refills can starve the very auxiliary sweep meant to keep their space
   wallet stocked, no matter how good the low-water hook is.
7. **Close the duress-wipe gap (#9).** Either (a) have the one-time `migrateCidToSlot` immediately
   remove its `from` keys once the copy is confirmed persisted (turning "copy, never move" into
   "copy, verify, then move" — safe since the flag-guarded idempotent copy already tolerates a
   crashed partial run), or (b) have the duress/emergency wipe additionally iterate every
   historically-known cid's LEGACY wallet keys (`walletStorageKeys(cid)`) the same way it already
   iterates several other legacy per-cid items, so "leave no trace" is actually complete.
8. **Add an epoch-based staleness sweep now, even though nothing needs it yet (pre-empts #7).**
   Even a no-op-today `pruneStale()` that reads each token's `e` against a configurable max-age
   and a `lastEpoch()`-driven UI hint ("wallet last topped up N days ago") would mean the very
   first time server-side TTLs activate, the client isn't starting from zero — it already has the
   plumbing lens 08 flags as the biggest unbuilt piece.
9. **Consider scaling thresholds/batches to observed consumption rather than fixed absolute
   counts.** Today every threshold (40/15/10) and batch (100/50/25/25) is a hardcoded constant
   regardless of a member's actual posting/messaging cadence. A channel-heavy member and a
   DM-only member hit the same `AUX_LOW_WATER=10` line at very different real-time rates; a
   simple exponential-moving-average of recent spend velocity feeding the next batch size would
   reduce both the on-demand-draw frequency for heavy users and the wasted-batch risk (#2) for
   light users who rarely need a full top-up.

---

## 4. Cross-cutting notes for the synthesizer

- **DRAW lens (01) ↔ WALLET lens (04):** the shared, purpose-agnostic per-epoch organizer quota
  (lens 01 #1/#2) is not just a draw-reliability problem — it directly undermines this lens'
  stocking-cadence design (Gap #5's compounding factor). Any fix to partition the quota by purpose
  should be evaluated jointly against both lenses' recommendations before implementation, since
  the wallet side's low-water thresholds were tuned assuming independent per-domain budgets that
  don't actually exist server-side.
- **SPEND/VERIFY lens (02) ↔ WALLET lens (04):** lens 02's F2 (space tokens spent before
  rate-limit/GroupGuard) and this lens' #1 (no refund path exists) are two halves of one finding —
  present them together to whoever prioritizes fixes; neither is complete without the other
  (finding the trigger without knowing there's no compensating mechanism, or vice versa,
  understates the severity).
- **SPEC/BACKLOG lens (08):** independently confirms "no token expiry exists, `postingTTL()==0`,
  TTL infra dormant" (their backlog #2) and "media-read wallets are plumbed-but-orphaned under the
  superseded per-media-epoch design" (their drift #4) — both corroborate findings in this report
  (§1.5, and the "picture/audio-read: no spend site exists" row in §1.3's table) via an entirely
  independent method (spec reconciliation vs. direct code tracing). High-confidence agreement.
- **Documentation lags reality across this whole subsystem.** Nearly every wallet/stocking code
  comment for space-write and media (`spaceWallet.ts:1-22`, `mediaWallets.ts:1-23`,
  `AppRuntime.ts:2380-2389` etc.) says "SHIPS DARK" / "inert today" / "nothing spends until an
  operator flips X." Per this task's own shared context and project memory,
  **`space_tokens_required` is live in production right now** — meaning every space-write
  behavior this report describes (including Gaps #1, #3, #4, #5, #9's blast radius) is **currently
  active for real members**, not a theoretical dark-ship concern. Any synthesis or prioritization
  should weight the space-write findings as live-production bugs, not future risk, and should
  flag the stale "ships dark" comments themselves as worth a documentation pass so future readers
  don't under-weight them the way a first read of this codebase naturally would.
- **`WalletHub`** (referenced by name in `capabilities.ts:68` and by lens 08) has no dedicated
  class — it is `AppRuntime.stockAuxiliaryWallets()` + `drawForWallet()`
  (`AppRuntime.ts:2409-2487`). Point any future refactor or doc at those two methods, not a
  search for a `WalletHub` symbol (there isn't one).
