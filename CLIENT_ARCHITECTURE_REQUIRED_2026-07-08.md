# Client-Level Architecture Required — to pair with the backend best-practice fixes
**Date:** 2026-07-08 · **Companion to:** `PRACTICES_AND_ARCHITECTURE_AUDIT_2026-07-08.md` and commit `877da18` (relay/organizer/deploy fixes).

The backend now **enforces** (moderator scopes, tag-scopes, author-note), **admits** (mailbox kinds 9026/9027), and — as the planned keystone — will **advertise** a `stiq-capabilities` block in its NIP-11 document. The client is the consuming party, and today it has almost **no** capability-negotiation surface: it reads no NIP-11 `limitation`/capability block in production (only `supported_nips`, and only in tests), hardcodes every relay limit/PoW/allowed-kind list as TS constants, drops the relay's `OK`-reason string entirely, and ignores `NOTICE`/`CLOSED` frames. This spec defines the client components required to close that gap.

Ordering matters: Components **1** (capabilities) and **9** (contract module) are the foundation everything else consumes.

---

## Component 1 — Relay Capability Client *(keystone)*
**Purpose:** one runtime-held, negotiated view of what the relay actually enforces, so the client stops hardcoding cross-process invariants.

- **Build:** generalize `parseSupportedNips` (`client/src/channels/groups.ts:603`) into `parseRelayCapabilities(doc) → RelayCapabilities`:
  `{ schemaVersion, enrollPow, dmPow, enforcedFlags{blindRequired, privateGroupReadAuth, bytesPerToken}, purposeKeyFingerprints{posting,binding,read}, allowedKinds, limitation{maxContentLength,maxEventTags,maxLimit}, supportedNips }`.
- **Fetch:** over Tor via `torFetchText` (`client/src/media/torHttp.ts`) with `Accept: application/nostr+json`, once per relay (re)connect from `AppRuntime.onRelayConnected` (`client/src/app/AppRuntime.ts:1338`). Cache on the runtime.
- **Fallback:** when the block is absent (older relay), fall back to today's constants — so this ships safely ahead of the relay advertising.
- **Replaces:** the `RELAY_SUPPORTS_NIP29` build constant (`config.ts:40`, `App.tsx:1756`) with the negotiated `supportedNips`.
- **Consumed by:** Components 4, 5, 6 (and 3 via `schemaVersion`).

## Component 2 — Act on `CLOSED` / `NOTICE` frames
**Purpose:** stop silently dropping relay-side subscription errors.

- `protocol.ts:128,130` already parses both; `RelayClient.handleMessageUnsafe` (`client/src/nostr/RelayClient.ts:941`) branches only on EVENT/EOSE/OK/COUNT/NEG. **Add `CLOSED` and `NOTICE` branches at `RelayClient.ts:959`.**
- `CLOSED`: remove the sub from `pendingSubs`/`knownSubIds`, drive `markSynced()` if it was the last pending sub (prevents `onSynced` hangs on `auth-required`/`restricted`), and emit a structured sub-error to a new listener set (mirror `syncListeners`).
- Prerequisite for the structured-error surface (Component 3).

## Component 3 — Structured errors + terminal `rejected` state *(biggest UX win; fixes B1)*
**Purpose:** distinguish a permanent policy rejection from a transient failure, and stop re-uploading rejected posts forever.

- **Outbox:** add a terminal `rejected` status (`client/src/nostr/outbox.ts:28`) that `unsent()` (`:128`) **excludes** — today `unsent()` returns everything except `confirmed`, so a relay-rejected post (`accepted:false`, not `offline`) is re-`deliver()`-ed on **every reconnect** (`AppRuntime.ts:1355`).
- **Classify the reason:** the `OK` `message` string is currently dropped. At the `OK` branch (`RelayClient.ts:963`) parse it into `{code, retryable}`. Until the relay emits machine codes (the deferred backend structured-error-code contract), key off the known relay prose prefixes (`blocked:`, `invalid:`, `pow:`, `auth-required:`); once `caps.schemaVersion` guarantees machine codes, switch to those.
- **Route it:** `deliver()` (`AppRuntime.ts:1448`) sets `rejected` for non-retryable codes (keeps `failed`/`sending` for offline/network), so reconnect-resend skips them.
- **Surface it:** `SendProgress.tsx:68` shows the reason and offers **Retry only when retryable**, Cancel otherwise. (Retry is wired today but semantically useless against a permanent rejection.)
- **Retire the prose regex:** the draw-cap scrape (`client/src/blind/drawExchange.ts:171`, `/at most (\d+)/`) becomes a schema-version-gated legacy fallback — trust the structured `data.cap` when `caps.schemaVersion` covers it.

## Component 4 — Capability-driven PoW
**Purpose:** let an operator raise `enroll_pow`/`dm_pow` without shipping a new client.

- Read `caps.enrollPow` / `caps.dmPow`; pass as the `powDifficulty` option at the existing call sites — enroll: `AppRuntime.ts:1194`, `App.tsx:1102/1134`; DM: `keys/identity.ts:119,126`. Fallback: `ENROLL_POW_DIFFICULTY` / `DM_POW_DIFFICULTY` (`config.ts:21,13`). The sites already thread `powDifficulty` as a parameter — a value-source swap, not a signature change.

## Component 5 — Domain-separation verification
**Purpose:** catch a stale/mis-provisioned join code before it silently fails every post.

- Today the post-vs-read blinding decision is purely presence/absence of `pk`/`rk` on the parsed `Community` (`drawExchange.ts:190-193`), parsed only from the **join code** (`join.ts:245-256`) — the positional community code carries neither. The only key check is local self-consistency (`AppRuntime.ts:1320`), never against the relay.
- **Add** a fingerprint check at the single authoritative community-resolution point (`AppRuntime.ts:1300-1322`): compare `walletKeyFingerprint(postKey/readKey)` against `caps.purposeKeyFingerprints`. On mismatch, surface **"community mis-provisioned — update your invite"** instead of a generic post failure.
- **Also** gate the `drawExchange.ts:190-193` fallback so `purpose:'read'` with no `rk` under known-domain-sep errors cleanly rather than silently blinding under the enroll key.

## Component 6 — Allowed-kinds lockstep + single kind list
**Purpose:** one source for "which kinds," validated against the relay.

- Collapse the three duplicated lists — `SUBSCRIBED_KINDS` (`events.ts:79`), `FEED_KINDS` (`subscriptionPlan.ts:44`), and `AppRuntime.FEED_KINDS` — into one shared export (part of Component 9).
- Validate (subset) against `caps.allowedKinds` at startup; warn on drift. Chokepoints: `createFeedAndDmPlan` (`subscriptionPlan.ts:278`) and the ingest gate `RelayClient.ingestEvent` (`RelayClient.ts:986`).

## Component 7 — Read-meter activation (kinds 9026/9027) *(largest new subsystem; ships dark)*
**Purpose:** turn on "lever 1" content-encryption read-metering. The relay now admits 9026/9027; the client's **seal** path (`blindSigner.ts:73`) and **open** path (`feed.ts:160`, `blindPost.ts:181`, `FeedItem.locked`) are already wired. What's missing is the **population loop** — every entry point is dark:

1. **Read-token wallet** — a new store parallel to `EpochWallet` for `purpose:'read'` tokens (drawn via `runTokenDraw` with `purpose:'read'`, the option already exists at `drawExchange.ts:90,191`). Today `runTokenDraw` is called only once, `purpose:'post'` (`AppRuntime.ts:1178`).
2. **Content-key storage wiring** — call `setContentKeyStorage(secureStorage)` at init (`AppRuntime.ts:751/910`) and `loadContentKeys(slotId)` on cold init + community switch (co-locate with `setActiveCommunityKey`, `AppRuntime.ts:1326`). Today `_storage` is never set, so all persistence no-ops.
3. **`AppRuntime.unlockContentEpoch(epoch)`** next to `drawTokens` (`AppRuntime.ts:1161`): draw a read token → `runReadUnlock({connect, organizerPubkey, token, epoch, powDifficulty})` → `setContentEpochKey` + `storeContentEpochKey` → `emit()`. The feed's `contentLockState` cache key (`feed.ts:307`) already forces the locked→unlocked rebuild.
4. **UI** — `FeedItem.locked` (`feed.ts:162`) tap → `unlockContentEpoch`. The render seam exists.
5. **Write side** — to actually *seal* new posts, `_writeEpoch` must advance past `-1`; it is fed only by `setContentEpochKey` (`contentKey.ts:57`), which needs the organizer's current-epoch (the organizer `recordPost`/publish-epoch path, also dark). **This is a three-party coordinated activation:** relay (done) → organizer `recordPost` wiring → client read-token + unlock. Keep dark behind a `caps` content-encryption flag until all three land.

## Component 8 — Onboarding-code forward compatibility
**Purpose:** let the organizer bump code versions without bricking un-upgraded clients.

- **Join code** (JSON envelope, already field-forward-compatible): relax `join.ts:176` from `version !== JOIN_VERSION` to *"version > known ⇒ parse known fields + warn; unknown keys ignored."*
- **Community code** (fixed 6-slot positional — the structural blocker): either migrate it to the same base64url-JSON envelope as the join code (converge the two), or widen `parseCommunity` (`community.ts:126`) to tolerate trailing fields and accept `version > COMMUNITY_VERSION` for the known leading positions. Evolve `SUPPORTED_VERSIONS` (`community.ts:33`) into a min-supported/max-known range.

## Component 9 — TS contract module *(client half of the shared `/contracts` registry)*
**Purpose:** one generated (or first, hand-consolidated) TS source of truth so client constants can't drift from relay/organizer.

- **Owns:** the `Kind` registry (incl. the inline `1222`/`1244` in `SUBSCRIBED_KINDS`, `PostState`, group kinds); all `stiq_*` tag names; mailbox kind pairs `9024–9027`; attestation `27555` + sub-tags; organizer `d`-tags; scalars `TOKEN_BYTES` / `MAILBOX_TTL_SECONDS` / `EPOCH_SECONDS`; and the `BLIND_CONTENT_KINDS` vs bound-npub partition (Component 10).
- **Fixes the confirmed dupes:** `enrollment.ts:126-127` hardcodes `stiq_token`/`stiq_sig` (should import `TAG_TOKEN`/`TAG_SIG`); `MAILBOX_TTL_SECONDS` declared 3× (`drawExchange.ts:58`, `readUnlock.ts:39`, `exchange.ts:35`); `TOKEN_BYTES` declared 2× (`blindTokenSource.ts:16`, `enrollment.ts:18`).
- **Pairs with** the relay Go and organizer Node generated artifacts; CI regenerate-and-diff enforces no cross-language drift.

## Component 10 — `BLIND_CONTENT_KINDS` reconciliation *(cleanup)*
**Purpose:** remove a misleading dead spec. `BLIND_CONTENT_KINDS`/`isBlindContentKind` (`protocol.ts:61,75`) have **zero callers** — real tokenization is community-key-gated inside `BlindSigner.sign` (`blindSigner.ts:57`), not kind-driven, so the `42`/`1311` "drift" is stale, not an active bug. Either (a) make `isBlindContentKind` a second gate in `BlindSigner.sign` and align the list to the relay (drop `42`/`1311`), or (b) delete the dead list and document. Then audit which signer the channel/live-chat (42/1311) publish paths use, to confirm client and relay agree on bound-npub vs blind for those kinds.

---

## Sequencing
```
Foundation:  [1] Capability client ──┐   [9] Contract module ──┐
                                      │                         │
UX win:      [2] CLOSED/NOTICE ──► [3] Structured errors + rejected  (fixes B1; independent)
                                      │
Thin consumers of [1]:  [4] PoW    [5] domain-sep verify    [6] kinds lockstep
                                      │
Large, dark:  [7] Read-meter  (gated on organizer recordPost + a caps flag)
Anytime:      [8] Forward-compat    [10] BLIND_CONTENT_KINDS cleanup
```

## Rollout / dark-launch (leans on the team's existing discipline)
- The **capability reader degrades gracefully** (absent block → today's constants), so ship it *ahead* of the relay advertising — no coordinated flip.
- **Structured errors** can parse today's relay prose prefixes immediately, then switch to machine codes when `caps.schemaVersion` reports them.
- **Read-meter (7)** and **full domain-sep activation (5)** stay dark behind a `caps` flag until all three parties align — the same clients-first discipline the codebase already uses for `blind_required`/`bytes_per_token`/domain-sep.

## Corrections to prior audit claims (verified against client source)
- The client reads **no** NIP-11 `limitation`/capability block today — only `supported_nips`, and only in tests. The capability surface must be **built**, not extended.
- The Retry button **is** wired (`SendProgress.tsx:68`) but is useless against a permanent rejection because the `OK` reason is dropped — the fix is reason-classification + a terminal `rejected` state, not a new button.
- `BLIND_CONTENT_KINDS` is **dead code** (zero callers); tokenization is community-key-gated, so the 42/1311 mismatch is a stale spec, not a live defect.
