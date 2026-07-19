# STIQ Token Draw/Spend Pathway — Consolidated Analysis

**Branch:** `worktree-token-pathway-analysis` @ fdff7ec · **Date:** 2026-07-19
**Method:** 8 parallel agents (4 Opus, 4 Sonnet), one per lens, cross-corroborated. Per-lens detail in `token-analysis/01..08-*.md`. This file is the synthesis; findings that ≥2 independent lenses hit are marked **[convergent]** and carry the highest confidence.

---

## Part 0 — Corrected mental model (the framing everyone must use)

The intake framing of "5 token kinds" was wrong in ways that matter. The truth:

- There is **one** cryptographic mechanism: RFC-9474 blind-RSA (`RSABSSA-SHA384-PSS-Deterministic`), delegated to Cloudflare's audited lib. Everything else is **domain separation on top of it via distinct RSA keypairs per purpose** — not tag strings the relay could ignore. This is a genuine strength.
- There are **8 purpose domains**, not 5 kinds:
  `enroll` (trust root, not wallet-pooled) + 7 spendable: **`post`, `read`, `picture-write`, `picture-read`, `audio-write`, `audio-read`, `space-write`**.
- "Media" = **4** domains (picture/audio × write/read), not 1.
- "Read/censorable" = the `read` pair, and **read tokens are organizer-verified (or not verified at all), never relay-verified** — a real architectural asymmetry.
- **`picture-read` / `audio-read` are mintable but have zero consumption path anywhere** — dead machinery.
- "Weight-pricing" is **not a token kind** — it's a cost multiplier on token *count* applied uniformly to post/space-write/media-write.
- **There is no token expiry anywhere.** The "media 4-day life" in the intake brief was a misreading of **"Phase 4d"** (a project-phase label). Confirmed independently by lenses 04 and 08. Consequence: the relay spent-set (`postingTTL()==0`) can never be pruned.
- **Production today enforces exactly one domain: `space_tokens_required` = ON.** All of post-blind, media, read/content-encryption, holder-proof, private-group-read-auth ship **dark** (built, flag-off, live-toggleable via `/api/activation` → SIGHUP).

### The one architectural insight that ties ~80% of the findings together

The system grew **one purpose at a time** (feed → space → media → read). Each purpose hand-rolled its own key-sync, drift-check, wallet, error-handling, and budget accounting instead of sharing a canonical primitive. After the **swk incident** (space-write key shipped only in the join code, never re-synced → enrolled members mis-blinded → relay rejected → wallet never filled → every channel/group/DM write bricked), a full round of hardening was applied — **but point-wise, to the `space-write` domain only**:

| Hardening applied after swk | space-write | post | picture/audio-write | read | binding/enroll |
|---|---|---|---|---|---|
| Live key broadcast (`stiq:token-keys`) | ✅ | ✅ | ✅ | ✅ | ✅ (base) |
| Client adopts live (`applyOrgConfig`) | ✅ | ✅ | ✅ | ✅ | n/a |
| **Relay hot-reloads enforcement on SIGHUP** | ✅ | ❌ | ❌ | n/a | ❌ |
| **Client drift-detect catches STALE key (not just absent)** | ❌* | partial | ❌ | dead | ❌ |
| **Draw-time mis-blind guard** | ✅ | ❌ | partial | partial | n/a |
| Relay verifies spend | ✅ | ✅ | ✅ | ✗ (organizer) | ✗ |

*space-write is live-broadcast + reactively guarded at draw, but the client still has **no** `spaceWrite` fingerprint field to compare against, so it can't detect a *stale* key.

**Read this table as the thesis:** every ❌ is a latent re-run of the swk incident, waiting for a flag flip or a key rotation. The "smoother system" is fundamentally **generalizing the space-write hardening into one purpose-indexed primitive** so that enabling or rotating any domain is a config row, not a new code path with its own latent swk bug.

---

## Part 1 — Finding registry (F1–F18)

Severity = impact × likelihood **given current prod posture**. "prod-live" = harmful today (space_tokens ON). "latent" = harmful the moment a dark flag flips or a key rotates. Each finding cites the lens(es) that found it.

### A. Prod-live now (space_tokens_required = ON)

**F1 [HIGH, prod-live — VERIFIED by Fable adversarial pass] — Token committed to the spent-set before later reject hooks, on BOTH the space and post domains, with no client-side recovery. [convergent: 02-F2, 04-#1; trace-confirmed]**
The relay marks the token spent inside the `membership` reject-hook (position 3) — `gateSpaceTokens` at `membership.go:927` (via `:490`/`:523`) for space kinds, and `handleBlindPost` at `membership.go:700` for post/media — **before** four reject surfaces that can still fire:
1. **Same hook, later:** `admitAttributed` rejects not-a-member (`:577`) / kind-not-permitted (`:569`) *after* the spend.
2. **Organizer hook (pos 4)** rejects post/media on `checkTags` (too-many-tags `organizer.go:434-436`, tag-scope `:449`), post rules, newcomer-links, author-note length for 1111 (`:386-387`).
3. **Ratelimit (pos 5)** is **not** exempt for attributed space content: `ratelimit.go:216-226` explicitly routes token-tagged content through `categorize()`/`admitUser()`/`admitDM()`; the exemption at `:224` is `isBlindPost && !isAttributedSpaceContent`, and `isAttributedSpaceContent` (`:544-548`) includes `{42,1311,9,11,12,1059}`. 42/1311→catChannel (per-user windows, `:274-282`), 1059→catDM (community-global per-minute cap, `:308-309`).
4. **GroupGuard (pos 6)** rejects paid chat kinds: unknown-group, not-a-member (kicked mid-flight), broadcast-only, comments-closed, reactions-closed (`groups.go:124-166`).
The relay's own comment admits it: *"an event later refused by GroupGuard has still paid. The client prevents that (it knows its roles before posting)"* (`membership.go:872-874`) — which is **false** for kick/close/delete races the client cannot see. The `relay.go:391-392` "catNone" comment I first read as an exemption is about group *management* events, not content — my initial "maybe moot" hedge was wrong-way.
**Bounded by:** `SpendAllForEvent` is idempotent by eventID (`store.go:287-296`), and `retryDm` re-sends the *same* wrap from the outbox (`AppRuntime.ts:7614-7616`) — so a **retried same-event** send is not double-charged. The unrecoverable loss is **abandonment**: the token sits in the spent-set forever and the event is never stored. Fix = commit-spend as the *final* reject hook (T0.6).

**F2 [HIGH, prod-live, VERIFIED by synthesis] — Silent drop on channel-broadcast space-token exhaustion. [convergent: 07-#1, 04-#3]**
`spendSpaceTokens` throws a **plain `Error`** (`AppRuntime.ts:2558`), not `BlindTokensExhausted`. `signPendingWrite`'s catch treats only `BlindTokensExhausted` as durable (`AppRuntime.ts:9457`); the `else` branch (`9466-9475`) drops the optimistic placeholder, deletes already-minted media blobs, and removes the recovery intent. **A channel post whose own signature exhausts space tokens disappears with no failure state and no retry** — only a one-shot Alert. A stale test (`mediaBlobPublish.channel.test.ts:457-460`) still asserts the pre-hook assumption "a broadcast's own signature can't exhaust tokens."

**F3 [HIGH, prod-live] — Group messages: no optimistic placeholder, no try/catch, and a permanently stuck ✕. [convergent: 07-#2/#4, 04-#4]**
`postToGroup` / `editGroupMessage` / `replyToGroupMessage` (`AppRuntime.ts:7017-7057`) wrap the identical space-token spend with **zero** try/catch and render **no** placeholder — nothing appears while the Tor draw is in flight, and a failure leaves only an Alert. Separately, `GroupView.tsx:501-531` threads `reason`/`onRetry`/`onCancel` into the chat bubble as props but **never wires them to a `Pressable`** — a relay-rejected group message shows a static, unexplained ✕ forever while a fully-capable backend retry sits unreachable. This is the "stuck-failed" defect class the codebase fixed elsewhere, reappearing here.

**F4 [MED, prod-live] — Token jargon leaks to the user. [07-#3/#5]**
`App.tsx runWrite` (`3192-3210`) only reframes `BlindTokensExhausted` / `SPACE_KEY_UNAVAILABLE`; the plain-Error space-token exhaustion leaks its raw string — *"out of space tokens (organizer allowance spent) — message not sent"* — straight to the UI, violating the codebase's own "never mention tokens" rule. `calmRejection` also has no case for the relay's actual reject code `space_token_required` (`membership.go:147,878`). (Fixing F2 by giving the throw a recognized type fixes most of F4 for free.)

### B. Latent brick — repeats the swk incident on the next flag flip or key rotation

**F5 [HIGH, latent] — Relay hot-reload covers only space-write; 4 other issuer key sets are construction-only while capabilities advertises them from live config. [convergent: 02-F1, 03, 06-#1 — THREE lenses]**
`Reloader.Apply` (`relay.go:55-92`) calls only `UpdateSpaceWriteIssuers`. Posting / picture-write / audio-write / binding issuer sets are "set once at construction, never mutated" (`membership.go:238-260`; no `Update*` method exists). Yet `capabilities.go:88-129` advertises those domains from **live** config. Activating media (or rotating the posting key) via the dashboard's config+SIGHUP path therefore **advertises the domain while the enforcement issuer stays nil** → `postingKeysForDomain` falls back to posting keys → every such spend rejected `[token_invalid]`. This is the exact advertise-vs-enforce shape that bricked space-write, unfixed for every other domain.

**F6 [HIGH, latent] — Client drift-detector (C5) can't catch a STALE key and covers 2 of 7 domains. [convergent: 06-#2, 03-#2]**
`RelayCapabilities.purposeKeyFingerprints` (`capabilities.ts:82-86,358-369`) has **no `spaceWrite` field**, though the relay advertises `issuer_key_fingerprints.space_write` live (`capabilities.go:97`). The C5 detector (`AppRuntime.ts:3194-3232`) therefore catches only "key absent," never "key wrong" — which is *worse* than the original swk bug, because a rotation that leaves a stale key sails straight through. `read`'s relay-side fingerprint is never emitted at all (`config.go` has no `ReadIssuerPublicKeys`), so the client's `readFingerprint` gate is dead code.

**F7 [MED, latent] — `post`/`pk` has no draw-time mis-blind guard, and the swk write-gate is untested. [01-#3/#4]**
The swk fix's `hasDomainSepKeys` write-gate (`drawExchange.ts:471`) **excludes `post`**; the C5 hard-block is schema-gated/dormant (`AppRuntime.ts:3196,3220`). With domain-sep on and a member missing `pk`, the client blinds under the enroll key while the organizer signs the post key → `finalize()` throws fatally → **feed posting silently bricked** until token-keys converges. The write-gate itself has no `space-write` test case in `drawExchange.test.ts`.

**F8 [MED, latent] — `publishTokenKeys()` — the entire safety net — is single-attempt, un-awaited, un-retried, no dashboard feedback. [06-#3]**
`publishTokenKeys()` / `publish()` (`organizer-nostr.mjs:173-183`, called at `organizer-server.mjs:2609-2610`) fires once, un-awaited, with no retry and no UI signal. The one mechanism that keeps the whole fleet's keys in sync can silently no-op (relay hiccup, Tor blip) → clients never converge → the swk class returns despite the fix.

### C. Smoothness when more than one domain is enabled

**F9 [HIGH, structural] — One shared per-(credId, epoch) draw budget AND request cap across all 7 purposes. [convergent: 01-#1/#2, 06-#4, 08-drift — THREE lenses]**
`organizer-server.mjs:1578-1608` keys draw accounting by `(credId, epoch)` only; `TOKENS_PER_EPOCH`=1000, `maxDrawsPerEpoch`=16 are shared across all purposes. The client draws each purpose as an independent batch (post 100 + space 50 + media 25×2 + read 25). Consequences: (a) heavy feed posting drains the shared budget → the next channel/DM draw returns "out of space tokens" though the member never sent a space message — a **misattributed brick**; (b) a multi-domain active day hits the 16-request cap → **every refill fails mid-epoch**. `MEDIA_TOKENS…SPEC §4a` promised a per-media quota knob that **does not exist** in code (spec drift). Enabling a new domain today adds *competition for a fixed pool*, not capacity.

### D. Durability / lifecycle

**F10 [HIGH, structural] — The draw path has no durable staging; a mid-draw kill loses the whole paid batch. [04-#2]**
A freshly-signed batch (up to 100 tokens) exists only in the JS heap between the organizer's response and the single `persist()` in `wallet.add()` (`wallet.ts:242-250`). A process kill in that window — likely, since draws run right after Tor connect when backgrounding is common — loses the entire batch unrecoverably (ephemeral per-draw keys preclude replay). The **spend** path is outbox-protected; the **draw** path has no equivalent.

**F11 [MED, structural] — No token expiry / per-epoch signing keys → the relay spent-set never prunes, grows unbounded, tokens replayable forever. [convergent: 02-F3, 08-#2, 05-#2]**
`postingTTL()` returns 0 (`membership/store.go:306-310`), so the double-spend set is correct but disk-unbounded, and there is no epoch after which a token dies. This also blocks the cross-relay double-spend story (currently per-relay spent-set; CRDT deferred).

### E. Dead / incoherent paths & drift

**F12 [MED, cleanup] — picture-read/audio-read mintable but never consumed; media-write exhaustion silently reroutes to the post wallet without the `stiq_dom` tag. [convergent: 03, 08-#4, 04-#6, 01]**
Two of the eight domains are pure dead weight (mint, never redeem). And when a media-write wallet is empty, `BlindSigner` silently reroutes the spend to the post wallet with no `stiq_dom` tag, invisibly bypassing per-domain pricing.

**F13 [LOW, cleanup] — `KIND_READ_AUTH=9028` is the one wire constant not centrally owned. [03-#3]**
A named const on the organizer (`organizer-server.mjs:251`), a bare inline literal on the client (`AppRuntime.ts:2709`), and absent from `contracts/index.ts` — the exact file whose purpose is to prevent wire drift.

**F14 [MED, absent — blocks the content_encryption flip] — Non-feed decrypt paths don't exist. [08-#3]**
`resolveContent` runs only in `feed.ts → toFeedItem`; comments, articles, and search results will render **ciphertext** the moment `content_encryption` flips.

### F. Security posture (dark-gated; do before enabling the relevant flag)

**F15 [MED, dark] — `holder_proof_required` is DARK on the feed blind path → feed tokens are bearer → in-flight (token,sig) theft window. [05-#1]**
`membership.go:449,692` + `config.go:186` default it false; `handleBlindPost` then skips `checkHolderProof`. A malicious mirror/first-receiver can steal an in-flight feed `(token,sig)` and race to spend it. Clients already emit proofs, so closing it is a SIGHUP flip. **The prod-active space path always enforces (`checkAllSpendProofs:924`), so DMs/channels are safe today.**

**F16 [LOW, dark] — Live `stiq:token-keys` is length-checked, not fingerprint-pinned. [05-#4]**
`join.ts:94` accepts any well-formed key; only the enroll key is cid-pinned. Organizer-key compromise → fleet-wide wallet-fill DoS (not forgery — the relay verifies its own keys). Author-gated + ingest-signature-verified, so mirrors can't forge.

**F17 [LOW, by-design] — Draws are mutually linkable. [05-#3]**
The organizer sees the same `credId=sha256(credToken)` on every top-up (`organizer-server.mjs:1554`), enabling a per-pseudonym behavioral profile. Bounded: unlinkable to npub *and* to spends — profiling of an anonymous pseudonym, not deanonymization.

### G. Observability

**F18 [MED] — No wallet/economy status surface exists anywhere. [07-#8]**
`AppSnapshot` has no wallet field, `walletBalance()` is dead code, and the 200-entry diagnostic ring buffer (`util/log.ts`) has zero production consumers. When a user reports "my messages won't send," there is nothing to distinguish draw-side (wallet empty, key mismatch) from spend-side (relay reject).

---

## Part 2 — What is already sound (do not "fix")

To keep the plan from churning good code:
- **Blind-RSA core is sound** — audited lib, CSPRNG blinding factor, deterministic variant is safe given high-entropy tokens, all three parties agree on the ciphersuite (05).
- **Double-spend is relay-authoritative, atomic, fsync-durable** — Badger spent-set keyed by `sha256(token)`, one global namespace, `SpendAllForEvent` all-or-nothing, idempotent by eventID (02).
- **Domain separation is cryptographic** (distinct keys per purpose), not a spoofable tag (02, 05).
- **Per-account/per-community siloing is sound by construction** — slot = permanent 1:1 (key, community) via CSPRNG UUID (04).
- **The draw core's reliability is genuinely good** — dual dedup (mailbox event-id + `reqHash`), global mutex, relay-replay recovery, delivery confirmed by the relay OK frame (01).
- **The DM failure/retry treatment (post-swk) is the gold standard** the rest of the app should copy (07).

The problem is **not** the cryptography or the core draw engine. It is **uniformity**: the hardening exists for one domain and one content type, and hasn't been generalized.

---

## Part 3 — Convergence map (why these are high-confidence)

| Finding | Lenses that independently found it |
|---|---|
| F1 burn-before-check + no refund | 02, 04 |
| F5 relay reload only space-write | 02, 03, 06 |
| F6 client drift can't catch stale | 03, 06 |
| F9 shared draw budget | 01, 06, 08 |
| F11 no expiry / unbounded spent-set | 02, 05, 08 |
| F2 channel silent drop | 04, 07 |
| F3 group no-placeholder / stuck ✕ | 04, 07 |
| F12 dead media-read / silent reroute | 01, 03, 04, 08 |

Eight of the eighteen findings are multi-lens. The plan (`TOKEN_FIXING_PLAN.md`) is ordered to fix these first.
