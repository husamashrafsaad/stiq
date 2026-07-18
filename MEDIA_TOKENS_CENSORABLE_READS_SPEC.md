# Media token domains + censorable reads — implementation spec

Status: **Phases 1–3 shipped** (`1d8dabb`). **Phase 4a shipped** (`5034043` — media issuer keys).
**Phase 5a shipped** (`879132b` — read-revocation gate). **Round 3 (this doc's update):** Phase 4b
(client media wallets + draws), Phase 4c (relay write-domain verification), Phase 5b client link
(write-epoch provisioning), and Phase 6 deploy config are now BUILT (all dark). Everything ships
**dark** (byte-identical until an operator flips config) and is activated by a **coordinated
migration** (§6), because the flip locks out clients that predate it.

## Round-3 delivery (2026-07-18) — what is now built vs deferred

**BUILT (dark, verified):**
- **4b** — `client/src/blind/mediaWallets.ts`: four `EpochWallet`s (picture/audio × write/read) keyed
  by `MediaPurpose`, distinct storage bases; `drawExchange` purpose union widened to 6 with per-purpose
  issuer-key routing + reader-auth on the READ family; join code `pwk/prk/awk/ark` parsed/persisted;
  AppRuntime constructs/rebuilds/fingerprint-binds/wipes the four wallets in lock-step.
- **4c** — relay `postingKeysForDomain(stiq_dom)` routes a media-claiming post to
  `picture_write_issuer_public_keys` / `audio_write_issuer_public_keys` (config), falling back to the
  posting keys when unconfigured (byte-identical). Single spent-set kept (key-set routing already
  blocks cross-domain reuse).
- **5b client link** — `stiq:content-epoch` ingestion (`CONTENT_EPOCH_D_TAG` + `parseContentEpochDoc`)
  + `AppRuntime.ensureWriteEpoch(connect)` provisions the current epoch's key on relay sync so
  seal-on-write actually runs. **Correction to the stale notes below:** the organizer epoch-drive
  (`publishContentEpoch` + `startContentEpochWatcher`) AND the locked-body tap UI (`onUnlockContent` →
  `unlockContentEpoch`, wired App.tsx → MainScreen → FeedList → PostCard) were ALREADY built — the
  "no UI / drive not wired" claims in §5a/§5b are obsolete.
- **6 deploy** — `deploy/stiq-up.sh` §9b now wires `picture_write`/`audio_write` issuer keys into the
  relay config under domain sep; a new guarded `STIQ_CONTENT_ENCRYPTION=1` opt-in (default 0) sets
  `content_encryption` + `read_auth_required` on the relay and `STIQ_READ_AUTH` on the organizer, with
  a loud one-way-flip guardrail.

**DEFERRED (documented, not built) — the "media-token activation" bundle:**
- **4d auto-draw/attach/spend** — the media wallets are drawable + relay-verifiable + siloed, but the
  compose path does not yet auto-DRAW media-write tokens, attach the `stiq_dom` tag + spend them on a
  media post, nor spend a media-READ token on view. This needs proactive media-wallet stocking + a
  BlindSigner seam that spends a media wallet for a blob. It is dark-only (needs media issuer keys +
  relay media-write issuers) and belongs with the same operator activation as sealing.
- **Per-media separate epoch keys** — media currently seals under the SINGLE content epoch (unlocked
  by a `read` token). For a picture-read/audio-read token to unlock media SPECIFICALLY, media must be
  sealed under a per-domain epoch key (4× the organizer custody). Core censorship works without it
  (single content epoch + read-revocation gate).
- **Production flip** — turning `content_encryption` on against the live fleet remains a deliberate
  operator step AFTER members update (§6). Not automated.

## The principle (asks #3 + #4)

**Enrollment issues two credentials.**

- **Write credential** — blind (RFC 9474 RSABSSA), unlinkable to any member. Draws *write* tokens
  (post / picture-write / audio-write). Posting stays anonymous and **uncensorable**. Unchanged from
  today except for the added media domains.
- **Read credential** — per-member, **identifiable**, revocable. Draws *read* tokens (post-read /
  picture-read / audio-read) and provisions reach. Reading becomes **censorable**: the organizer
  refuses to renew a revoked member's read tokens (and withholds the epoch keys), so a censored
  member keeps posting blindly but can no longer decrypt fresh content.

Net guarantee: **the organizer learns who *reads* (and can cut them off), never who *wrote* what.**
The relay learns neither — it only ever sees Tor traffic + opaque token-bearing events.

The per-media **read tokens** (ask #3) and the censorship lever (ask #4) are the *same* mechanism:
media bodies are sealed under rotating epoch keys, and the read token that unlocks them is drawn
against the identifiable read credential. Metering media reads == the censorship control.

## Current state (from recon — what already exists, dark)

- **Three token domains already merged**: enrollment (`K_enroll`), posting (`K_post`,
  `POST_WALLET_ITEMS`), read (`K_read`, `READ_WALLET_ITEMS`) — separate wallet pools, cannot bleed.
  Weight-pricing (`bytes_per_token`) merged, dark at 0.
- **Per-domain issuer keypairs** are THE separation mechanism (blind-RSA can't embed a domain tag —
  it signs opaque bytes). Generic helper `loadOrMintPurposeKey('<domain>_token_key')` in
  `issuer/organizer-server.mjs`, gated `STIQ_TOKEN_DOMAIN_SEP=1`. Relay has `PostingIssuerPublicKeys`
  + `BindingIssuerPublicKeys` (`SetPostingIssuers`/`SetBindingIssuers`); **no `ReadIssuerPublicKeys`**
  (reads never touch relay admission).
- **Read-token meter is code-complete but 100% inert**: `client/src/blind/readUnlock.ts`
  (`runReadUnlock`, kinds 9026/9027), `AppRuntime.unlockContentEpoch`, organizer
  `issuer/contentEpochKeys.mjs` (custody, per-token spent-set) + `mailbox.mjs handleUnlock`.
  Inert because (1) relay never advertises `content_encryption` capability, (2) nothing seals
  content (`BlindSigner.sign` only seals when `getWriteContentKey()` != null, which never happens),
  (3) no UI unlock affordance.
- **Reach = one SHARED Tor client-auth key** (`community.auth`, env `STIQ_ONION_AUTH_KEY`, join-code
  `oa`/`rs[i][1]`). Revocation today = full re-key (locks out everyone).
- **Draw is fully anonymous**: organizer's only handle is `credId = sha256(enrollment token bytes)`,
  unlinkable to npub by blind-RSA construction. `signKey = purpose==='read' ? readKey : postKey`.
- Relay routing table for per-kind blind handling: `blindContentKinds` in
  `relay/internal/policy/membership.go`. Spent-set: one flat badger `spentDB`, unpruned
  (`postingTTL()==0`).

## Phase 4 — media token domains (ships dark)

Add four domains: `picture-write`, `picture-read`, `audio-write`, `audio-read`.

### 4a. Issuer (`issuer/organizer-server.mjs`)
- Under `STIQ_TOKEN_DOMAIN_SEP`, mint four more keys via the existing generic helper:
  `loadOrMintPurposeKey('picture_write_token_key')`, `'picture_read_token_key'`,
  `'audio_write_token_key'`, `'audio_read_token_key'`. When domain-sep is OFF, all fall back to the
  legacy issuer key (byte-identical to today).
- `drawTokensForMember`: extend `signKey` selection from a ternary to a lookup keyed on
  `payload.purpose` ∈ {post, read, picture-write, picture-read, audio-write, audio-read}. Keep the
  per-credential-per-epoch draw quota (`draws.json`), but bucket **per (credId, purpose, epoch)** so
  each domain has an independent budget (this is the organizer's per-media write/read knob).
- Expose all six purpose pubkeys via `GET /api/token-keys` (already returns enroll/post/read).
- Dashboard: extend the Tokens tab's per-epoch quota to per-domain quotas (optional; can default all
  media domains to the post quota initially).

### 4b. Client wallets (`client/src/blind/`)
- Four new `class XWallet extends EpochWallet` with distinct storage bases (mirror `readWallet.ts`'s
  `READ_WALLET_ITEMS`): `PIC_WRITE_WALLET_ITEMS`, `PIC_READ_WALLET_ITEMS`, `AUD_WRITE_WALLET_ITEMS`,
  `AUD_READ_WALLET_ITEMS`. Each namespaced by `activeCid`, rebuilt in `rebuildIdentity()` (same
  "rebuild anything capturing this.identity" rule that bit the posting wallet/contentSigner before).
- `drawExchange.ts`: widen `DrawOptions.purpose` to the six-value union; extend `tokenIssuerKey`
  selection (currently a ternary on `community.postIssuerPublicKey`/`readIssuerPublicKey`) with the
  four media issuer keys carried on the community record (join-code fields, §6).
- `community.ts` / `EnrolledCommunity`: add `picWriteIssuerPublicKey?`, `picReadIssuerPublicKey?`,
  `audWriteIssuerPublicKey?`, `audReadIssuerPublicKey?` (join-code `pwk`/`prk`/`awk`/`ark`), each
  guarded by the absent-stays-absent `upsert` rule.

### 4c. Relay write-domain verification (`relay/internal/policy/`)
- The relay is content-blind, so per-media WRITE enforcement routes by a **relay-visible domain tag**
  the client attaches: `['stiq_dom','picture'|'audio']`. For **standalone media kinds** (voice
  1222/1244, and a picture kind if introduced) the relay can additionally REQUIRE the matching domain
  by kind (`blindContentKinds` already routes per-kind). For **inline** media in a note the relay
  can't see it, so the domain tag is advisory + weight-priced (consistent with the accepted
  "per-wallet, light-version" threat model; the real ceiling is the organizer's per-domain draw
  quota).
- Add `PictureWriteIssuerPublicKeys` / `AudioWriteIssuerPublicKeys` config + `SetPictureWriteIssuers`
  / `SetAudioWriteIssuers`, and route token verification in `handleBlindPost` by the `stiq_dom` tag
  to the right key set (fall back to posting issuers when absent → byte-identical to today).
- **Per-domain spent-sets**: today `SpendAllForEvent` uses one flat `spentDB`. Prefix token ids by
  domain (or separate badger prefixes) so domains don't collide and can later have independent
  prune/TTL policy. (Read domains need NO relay change — read tokens never touch relay admission.)

### 4d. Attach / spend
- Compose: when a post carries a picture/voice, `BlindSigner` attaches the matching **write** tokens
  (weight-priced) from the media wallet + the `stiq_dom` tag, in addition to (or instead of) post
  tokens per policy.
- View: tapping to load a sealed picture / play a sealed clip spends a **read** token via
  `runReadUnlock` against the picture-read / audio-read domain to obtain that media's epoch key.

## Phase 5 — per-member read credential + content sealing (the censorable-reads flip)

### 5a. Read-revocation gate — **DELIVERED** (dark by default)
Implemented as npub-identified read draws, unifying with the ban model rather than a separate
enrollment credential (simpler, no join-code change, and reuses the npub the organizer already knows):
- A READ-purpose token draw carries a **member-signed reader-auth** (kind 9028, rides inside the
  NIP-44 draw payload — never published). `issuer/organizer-nostr.mjs verifyReaderAuth` returns the
  signer's real pubkey; impersonation is impossible (a member can only authenticate as themselves —
  pinned by `issuer/readers_revocation_test.mjs`).
- `drawTokensForMember` (issuer) refuses a read draw whose npub is in `read_revoked.json`, gated by
  `STIQ_READ_AUTH` (off → read draws stay anonymous, byte-identical). The WRITE path never reaches
  this, so posting stays blind + uncensorable.
- Dashboard **"Read access" tab** + `GET/POST /api/read-access` revoke/reinstate reading by npub.
- Client: `drawExchange.ts` carries `readerAuth`; `AppRuntime.unlockContentEpoch` signs it with the
  identity key when `caps.enforcedFlags.readAuthRequired`. Relay advertises `content_encryption` +
  `read_auth_required` (config flags, default off). tsc + jest 284 suites green; relay build+tests
  green; issuer suite green.
- REMAINING for the live flip: seal-on-write must actually run (needs an unlocked epoch — 5b), the
  locked-body tap UI, organizer epoch-drive, and the coordinated migration (§6). Until then the gate
  is real but dormant (nothing is sealed, so there is nothing a revoked member is kept from yet).

### 5b. Content sealing activation
- Relay advertises the `content_encryption` capability (add `config.ContentEncryption` +
  `enforced.content_encryption` in `relay/internal/relayapp/capabilities.go` — currently ABSENT, the
  reason the whole meter is inert). Advertise the read-issuer fingerprint(s) too (`read` is hardcoded
  empty today).
- Write path: `BlindSigner.sign` seals `clean.content` under the current epoch key when the relay
  advertises the capability (the plumbing — `contentKey.ts`, `['encrypted','nip44'],['ke',E]`,
  `resolveContent`/`isSealedContent`/`contentLockState` — already exists). Media (pic/audio) sealed
  under a **separate** per-domain epoch key so viewing media specifically needs a picture-read /
  audio-read token.
- Read path + UI: `feed.ts` already computes `locked`/`lockedEpoch` on `FeedItem`; add the missing UI
  affordance (a "tap to unlock over Tor" handler that calls `AppRuntime.unlockContentEpoch` →
  `runReadUnlock`). Grep confirms NO UI renders this today.
- Organizer drives `recordPost()` (deduped feed-count subscription) and publishes the current epoch
  (`stiq:content-epoch`), rotating every `STIQ_CONTENT_ROTATE_EVERY` posts.

### 5c. Reach (optional coarse backstop)
- User chose the read-token meter, not per-member onion-auth, so reach stays the shared key for now.
  The read credential + sealing is the censorship lever. Per-member onion-auth remains a future
  coarse add-on (would reuse the `readerId` handle).

## Phase 6 — migration + deploy + rollout

- **Join code v5**: carries the six issuer pubkeys (`pwk/prk/awk/ark` + existing `pk/rk`) and the
  read-credential enrollment path. `SUPPORTED_VERSIONS` gains 5; v1–v4 still parse.
- **deploy/stiq-up.sh**: set `STIQ_TOKEN_DOMAIN_SEP=1`, `bytes_per_token=<N>`,
  `content_encryption=1`; mint the media issuer keys; provision `readers.json`.
- **Rollout ORDER (must be coordinated — the flip locks out older clients):**
  1. Ship the new client (understands v5 + sealing + read-unlock UI) to members.
  2. Members update.
  3. Flip `content_encryption=1` + `bytes_per_token>0` on the relay; enable domain-sep on the
     organizer; reissue the v5 join code.
  4. Old clients (pre-sealing) can no longer decrypt sealed bodies — expected, communicated.
- **Never** flip `content_encryption` on the relay the instant the binary swaps — that bricks the
  current fleet. Activation is an operator step after members update.

## Test plan
- Cross-impl parity (extend `blind/tokenCost.test.ts` ↔ `relay/.../weightprice_test.go`
  `TestChargeableParity`) for each new write domain.
- Go integration (mirror `blindpost_integration_test.go`): media-write token accepted / wrong-domain
  rejected / double-spend rejected, per-domain spent-set isolation.
- Client: per-domain wallet isolation (mirror `blindSilo.regression.test.ts`); read-unlock spends
  the read wallet not the post wallet; sealed body withheld until unlock.
- Issuer: extend `token_domain_sep_test.mjs` for six purposes; new `readers_revocation_test.mjs`
  (revoked reader's read draw refused; write draw still succeeds).
- Sealing E2E: seal → locked FeedItem → unlock spends read token → plaintext; revoked reader stuck
  locked while still able to post.

## Risk register
- **Un-gameable-by-construction invariants to preserve** (from the weight-pricing red-team): exclude
  `stiq_token`/`stiq_sig`/`stiq_spend` from chargeable size; dedupe by token id before RSA verify;
  all-or-nothing `SpendAll`; UTF-8 byte parity client↔relay. Each new write domain must keep these.
- **Read-credential privacy**: making reads identifiable to the organizer is the whole point of
  censorable reads, but it IS a threat-model change — reads are no longer anonymous to the organizer
  (still anonymous to the relay; writes still anonymous to everyone).
- **Migration lock-out**: content-sealing flip is one-way for a member until they update; stage it.
