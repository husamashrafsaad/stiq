# TOKENS EVERYWHERE — unified wallet + space-write tokens + sealed space reads

**Round of 2026-07-18 (branch `claude/tokens-everywhere`).** Extends the blind-token economy to
EVERY form of content in the app — channels, groups, and DMs, not just the blind feed path — under
the user's standing directive: token pulling must (1) never weigh the device down, (2) be the most
secure mechanic available, (3) cover every content form. The security constitution is unchanged and
VERBATIM: *posting stays uncensorable — not even the organizer can stop a member writing; the most a
mod/org can do is ban (→ advisory mod log). Reading is stoppable by the organizer.*

Everything here SHIPS DARK behind capability flags, exactly like the media-token/censorable-reads
round (see `MEDIA_TOKENS_CENSORABLE_READS_SPEC.md`, @7ca96fd).

---

## 0. The four token planes after this round

| Plane | Purpose strings | Draw carries reader-auth? | Spent on | Verified by |
|---|---|---|---|---|
| Enroll | (K_enroll, not in `signKeyByPurpose`) | no | membership credential + draws | organizer + relay binding |
| Write, anonymous | `post`, `picture-write`, `audio-write` | **never** (uncensorable) | blind feed events (kinds 1,7,1111,1018,1068,1222,1244,30023,30351) | relay `handleBlindPost` |
| Write, attributed | `space-write` | **never** (uncensorable) | bound-npub space content (1311, 9, 12, h-tagged 7) + DM wraps (1059) | relay space-token gate (NEW) |
| Read | `read`, `picture-read`, `audio-read` | **yes when `read_auth_required`** (censorable) | content-epoch unlocks (9026/9027) | organizer custody |

The invariant that makes posting uncensorable is *structural*: no write-purpose draw ever includes a
kind-9028 reader-auth, so the organizer cannot tell WHOSE write tokens it is signing and therefore
cannot selectively refuse them. `space-write` inherits this — the organizer's `READ_PURPOSES` set
(`issuer/organizer-server.mjs`) does not include it.

An attributed-write event is signed by the member's real npub (roles + display identity intact); the
tokens attached to it prove "a member in good standing paid the spam price", NOT "who". The relay
learns nothing new: it already saw the npub signature on these kinds.

## 1. Wire contract (cross-layer, must match byte-for-byte)

### 1.1 Purpose string, keys, join code
- Purpose string: **`space-write`** (organizer `signKeyByPurpose`, client `DrawPurpose`).
- Organizer key files: `space_write_token_key_private.pem` / `_public.b64` (minted under
  `STIQ_TOKEN_DOMAIN_SEP=1`, like the six existing purpose keys).
- Join code field: **`swk`** (base64 SPKI), sibling of `pk/rk/pwk/prk/awk/ark`.
- `/api/token-keys` field: **`spaceWritePubKey`**.
- Client community fields: `Community.spaceWriteIssuerPublicKey` /
  `EnrolledCommunity.spaceWriteIssuerPublicKey` (fallback: `issuerPublicKey`, like every domain).
- Relay config: **`space_write_issuer_public_keys`** (PEM list) + **`space_tokens_required`** (bool).

### 1.2 Space spend proof — the all-proofs holder chain
Reuses the P3 primitives verbatim (`SPEND_DOMAIN = 'stiq-spend-v1'`, `spendMessage(pubkeyHex) =
sha256(utf8('stiq-spend-v1') ‖ pubkeyBytes)`, tags `stiq_token`/`stiq_sig`/`stiq_spend`, standard
base64) with ONE structural difference from the blind path:

- Blind path (unchanged): event signed by token 0's secret; `N-1` proofs (token 0 proof-free).
- **Space path (new): event signed by the member npub (or the DM wrap's ephemeral key). NO token
  equals `event.pubkey`, so EVERY token carries an explicit proof: `len(proofs) == len(tokens)`,
  `proofs[i] = schnorr.sign(spendMessage(event.pubkey), q_i)`.**

Tag order mirrors `assembleBlindEvent`: all `[stiq_token, stiq_sig]` pairs (positional), then all
`stiq_spend` proofs in the same token order. No `stiq_attr` (the npub signature IS attribution; DM
wraps stay unattributable by design). No `stiq_dom` (the kind itself selects the space domain).

The two shapes cannot be confused: the relay routes by KIND (blind-content kinds → blind chain,
space kinds → space chain), and each chain's proof-count equation rejects the other's shape.

- Token cost: same weight pricing as the blind path — `ceil(chargeableBytes / bytes_per_token)`,
  min 1, where `stiq_token`/`stiq_sig`/`stiq_spend` tags are weight-exempt (client `tokenCost.ts`,
  relay `weight.go` — both already generic; zero changes).
- Spent-set: same store, same `SpendAllForEvent` idempotency (same signed event re-published spends
  nothing; a different event reusing a token id → `token_spent`).

### 1.3 Which kinds pay space tokens
Client attaches + relay (when enforcing) requires, for **member content** only:

| Kind | What | Signer |
|---|---|---|
| 1311 | channel message + edit | npub |
| 9 | group chat + edit | npub |
| 12 | group reply | npub |
| 7 | channel/group reaction (identity-signed; the blind kind-7 feed path is untouched) | npub |
| 1059 | DM gift wrap (chat + DM reaction) | ephemeral wrap key |

**Never token-taxed (control plane / joining / recovery):** 30311 channel create/edit, 9007/9002
group create/meta, 9021 join request (a joiner has no wallet yet — taxing this would brick
enrollment), 9022 leave, 9000/9001 add/remove, 9008/9009, 30079 key delivery, 30078 settings/invite
docs, 0/1984/10000/10003/10009, 9011 binding, mailbox kinds. Kind 42 is defined but never published
by this client (NIP-53 only); the relay gate still covers it defensively.

### 1.4 Relay capability advertisement (client's activation signals)
`stiq-capabilities` gains, inside `enforced`:
- **`space_tokens_required`** (bool, default false) — client attaches space tokens IFF this is true.
  Two-sided dark: today's relay rejects token-tagged space kinds outright (`handleBlindPost` kind
  check), so the client MUST NOT attach until the relay advertises; the relay only requires when the
  operator flips the config.
- **`media_write_domains`** (array of `"picture"`/`"audio"`, omitted when empty) — present per
  domain IFF that domain's write-issuer key list is configured. This is the missing activation
  signal for Phase 4d: a client must not spend media-write-key tokens with `stiq_dom` until the
  relay confirms it verifies that domain against the media key (otherwise the tokens fail against
  the posting-key fallback and the post dies).

Client parse: `enforcedFlags.spaceTokensRequired`, `mediaWriteDomains: {picture, audio}` — absent ⇒
false (byte-identical fallback).

## 2. Relay changes (`relay/internal/...`) — all dark until configured

1. `config.Config`: `SpaceWriteIssuerPublicKeys []string`, `SpaceTokensRequired bool`.
2. `policy.Membership`: `spaceWriteIssuers []*rsa.PublicKey` + `SetSpaceWriteIssuers`,
   `spaceTokensRequired` + setter (hot-reload like `SetBlindRequired`).
3. `spaceContentKinds = {42, 1311, 9, 11, 12}` (11 defensively; client never emits it). 1059 is
   handled in its own branch (below). DISJOINT from `blindContentKinds` — routing is unambiguous.
4. `RejectEvent` routing:
   - space kind + `hasToken(event)` → `handleSpaceTokenPost` (NEW): extract positional creds
     (reused `extractCredentials`), dedup, cap 256, RSA-verify each against
     `spaceWriteIssuers` (fallback: general `issuers` when unconfigured-but-tokens-present is
     impossible — see below), price via `TokenCost`, require `len(distinct) >= need`, verify the
     ALL-PROOFS chain (`len(proofs) == len(creds)`, every token schnorr-verified against
     `spendMessage(event.pubkey)`; free-byte bound `spendTagCount > len(creds)` rejected), then
     `SpendAllForEvent`. THEN fall through to the normal bound-npub checks (membership binding,
     GroupGuard etc. still apply — tokens are additive, not a bypass).
   - space kind + no tokens + `spaceTokensRequired && len(spaceWriteIssuers)>0` → reject
     (`space_token_required` code). Flag off ⇒ byte-identical admission to today.
   - space kind + tokens + NOT configured → reject as today (token-tagged space kinds are already
     rejected by the `handleBlindPost` kind gate; keep that shape — the client never attaches
     without the capability flag).
   - 1059: token check (when enforcing) runs IN ADDITION to the existing PoW gate; wrap stays
     membership-exempt (unattributable by design) — the tokens themselves prove membership economy.
5. Rate limiter (`ratelimit.go`): the `isBlindPost` short-circuit exempts token-tagged events from
   the per-npub windows — SAFE for the anonymous blind path (throwaway signer) but WRONG for
   attributed space content, which stays npub-signed. If space content were exempted, turning on
   `space_tokens_required` would silently disable the organizer's `Channel`/`DMGlobalPerMin` windows
   (the shared per-credential token quota, 1000/day, is ~20× the default 50/day Channel cap). FIX:
   `isAttributedSpaceContent(event)` (channel/group messages, DM wraps, h-tagged reactions) is
   excluded from the exemption, so those flow through `categorize`/`admitUser`/`admitDM` as before —
   the token is an ADDITIONAL brake, never a replacement for the rate window. (Adversarial-review
   Finding 1; regression test `TestSpaceTokenContentStillRateLimited`.)
   OPERATOR CAVEAT (review Finding 3, pre-existing): domain separation is enforced only by DISTINCT
   RSA issuer keys per purpose. The deploy always mints a separate `space_write_token_key_*`, so key
   reuse can't happen through `stiq-up.sh`; a hand-edited relay config that points two purpose key
   lists at the same key would collapse their separate budgets. Same property as the media domains.
6. Capabilities: §1.4. Also add `space_write` fingerprints to `issuer_key_fingerprints`.
7. Tests: routing (space kind w/ tokens under space keys admits; wrong-key rejects), all-proofs
   chain (missing proof / swapped proofs / token==pubkey blind-shape rejects), enforcement flag
   (off ⇒ tokenless admits; on ⇒ tokenless rejects, control-plane kinds still admit), 1059 both
   gates, weight pricing parity, byte-identical-when-unconfigured.

## 3. Client changes

### 3.1 Space wallet + unified WalletHub scheduler (device-light mechanic)
- `blind/spaceWallet.ts`: `SPACE_WALLET_ITEMS` base `stiq.spacewallet.*` — an `EpochWallet`
  subclass exactly like `ReadWallet`. Per-slot namespacing, fingerprint self-heal, duress wipe,
  fresh-mint clear — all inherited.
- `DrawPurpose` union gains `'space-write'`; `purposeIssuerKey`/`issuerKeyForPurpose` map it to
  `spaceWriteIssuerPublicKey`; `isReadPurpose` unchanged (space-write is a write → no reader-auth).
- **WalletHub** (in AppRuntime): ONE scheduler pass owns every domain instead of N independent
  timers. A domain table `{purpose, wallet(), batch, lowWater, active()}`:

  | domain | batch | low-water | active when |
  |---|---|---|---|
  | post | 100 | 15 | always (unchanged) |
  | space-write | 50 | 10 | `caps.spaceTokensRequired` |
  | picture-write | 25 | 5 | `caps.mediaWriteDomains.picture` |
  | audio-write | 25 | 5 | `caps.mediaWriteDomains.audio` |
  | read / picture-read / audio-read | 25 | — | lazy (drawn on unlock; unchanged) |

  One pass = sequential per-domain draws over the SAME connect factory (each `runTokenDraw` keeps
  its own retry/idempotency machinery), single-flight guarded, chunked blinding (existing
  `BLIND_YIELD_EVERY=6`) — so a full multi-domain top-up costs a handful of sequential mailbox
  round-trips in the background, never a UI hitch, and fires from the SAME triggers as today
  (connect/foreground proactive pass + post-spend low-water check). Inactive domains cost zero.
  Anonymity note: pre-stocking ahead of need is what breaks the draw↔spend timing correlation; the
  hub preserves it for every domain. The shared organizer quota (1000 tokens/credential/day, 16
  draw requests/epoch) comfortably covers the worst-case full stock (100+50+25+25 = 4 requests).

### 3.2 Space signer seam (attach + seal)
New AppRuntime helper `signSpaceContent(unsigned, opts)` used by the ~8 content call sites
(`postToChannel`, `editChannelMessage`, channel branch of `signPendingEvent`, `postToGroup`,
`editGroupMessage`, `replyToGroupMessage`, `reactToGroupMessage`, `reactToChannelMessage`):
1. **Seal (censorable space reads, rides the existing `content_encryption` master gate):** if the
   space seals under a SpaceKey (private group) → unchanged. ELSE if
   `caps.enforcedFlags.contentEncryption` and a write content-epoch key is provisioned
   (`getWriteContentKey`, same `ensureWriteEpoch` provisioning as the feed) → seal `content` under
   K_E with the SAME `['encrypted','nip44'] + ['ke', epoch]` tags the feed/BlindSigner uses.
   Reader disambiguation is deterministic: holding a SpaceKey (or the space being locally marked
   encrypted) ⇒ `ke` is a SpaceKey epoch; otherwise ⇒ `ke` is a content epoch (feed rule).
   DMs are NEVER K_E-sealed (e2e already; the organizer has no business in them).
2. **Attach (spam-brake):** if `caps.enforcedFlags.spaceTokensRequired`: compute
   `need = tokenCost(content, tags, caps.bytesPerToken)`, `spaceWallet.spendMany(need)` (on
   exhaustion: `drawNow`-and-retry once, mirroring `feedSigner`), append token/sig pairs + an
   all-proofs `stiq_spend` chain bound to the member npub (`spendMessage(identity.pubkey)`), sign
   with `identity`. Flag off ⇒ plain `identity.sign`, byte-identical to today.
3. Failure honesty: if the flag is on and tokens are genuinely unavailable (organizer allowance
   spent), the write fails LOUDLY like a feed post would — never silently unsent.

### 3.3 DM wrap attach
`mineGiftWrap` gains an async `attachTokens?: (wrapPubkeyHex) => Promise<string[][]>` seam
(the ephemeral wrap key is minted inside): `sendDM`/`reactToDM` pass a closure that spends from the
space wallet and builds the all-proofs chain bound to the WRAP's ephemeral pubkey. Gated on the
same `spaceTokensRequired` flag. The wrap stays ephemeral-signed and unattributable — tokens prove
the spam price was paid, not who paid it.

### 3.4 Media attach (Phase 4d attach-half)
In `BlindSigner.sign` (the 30351 blob path): when the blob is a picture and
`caps.mediaWriteDomains.picture` → spend from the `picture-write` wallet and tag
`['stiq_dom','picture']` (audio ⇔ `audio-write`). Media wallet empty ⇒ fall back to the post
wallet WITHOUT `stiq_dom` (posting never breaks; relay verifies fallback tokens against posting
keys as today). Caps flag absent ⇒ byte-identical to today (no `stiq_dom`, post wallet).

### 3.5 Space read path (K_E fallback)
`decryptSpaceMessages`: for a sealed message in a space we hold NO SpaceKey for and don't consider
SpaceKey-encrypted, try the CONTENT epoch key (`getContentEpochKey(ke)`); on miss, surface the same
locked-affordance→`unlockContentEpoch` flow the feed uses (spend one read token, unlock the whole
epoch). This makes channel/public-group reading censorable through the EXACT read meter the feed
uses — one mechanism, every surface.

### 3.6 Per-space rekey on LEAVE (closes the space-read hole)
Today `rotateSpaceKey` fires only on kick (9001). A VOLUNTARY leaver (9022) keeps the current
SpaceKey and can read all FUTURE messages. Fix: when an owner/admin's client observes a member
leaving a private/encrypted space it holds keys for (the 9022 or the roster shrink), it calls the
existing `rotateSpaceKey(spaceId, leaverPubkey)`. Dedup guards: only the OWNER rotates when online
(admins defer — mirrors the existing owner-wins rule for concurrent rotations, and
`shouldReplaceSpaceKey` already resolves stragglers); a rotation for the same (space, leaver) is
fired once. Deny/revoke-invite still never rotate (never held a key).

## 4. Organizer changes (DONE in this round)
- `space-write` in `signKeyByPurpose`; `spaceWriteKey` minted under `STIQ_TOKEN_DOMAIN_SEP` as
  `space_write_token_key_*`; join-code `swk`; `/api/token-keys.spaceWritePubKey`.
- `.gitignore` glob `*_token_key_private.pem` / `*_token_key_public.b64` (also closes the gap where
  the four media purpose-key files were never ignored).
- Hardening: reader-auth epoch binding now ENFORCED (±1 day tolerance) — a captured 9028 can no
  longer pass the read gate indefinitely. Space-write is NOT in `READ_PURPOSES` (uncensorable).
- Quotas: deliberately UNCHANGED — the per-credential shared pool (`TOKENS_PER_EPOCH`=1000/day,
  `maxDrawsPerEpoch`=16) already meters all purposes together; no new config knob.

## 5. Deploy (`deploy/stiq-up.sh`)
- §9b: write `space_write_issuer_public_keys` into relay config from `/api/token-keys`
  `spaceWritePubKey` (PEM-wrapped), sibling of the picture/audio blocks.
- NEW guarded env `STIQ_SPACE_TOKENS=1` (default 0) → sets relay `space_tokens_required: true`.
  Requires `STIQ_TOKEN_DOMAIN_SEP=1`. Operator flips it only after the member fleet updates
  (an old client cannot attach tokens and would be refused).
- `STIQ_CONTENT_ENCRYPTION` (existing, still default 0) now additionally governs space-content
  sealing client-side — same single flip, wider coverage, same warning.

## 6. Activation ladder (operator runbook)
1. Deploy relay + organizer + dashboard (this round) — zero behavior change anywhere.
2. Fleet updates to this client — still zero change (flags all off).
3. Flip `STIQ_SPACE_TOKENS=1` (relay `space_tokens_required` + keys already configured): clients
   start stocking space wallets + attaching; relay starts requiring. Channels/groups/DMs now share
   the feed's anti-spam economics.
4. (Later, independent) flip `STIQ_CONTENT_ENCRYPTION=1`: feed AND channel/public-group bodies seal
   under K_E; reading everywhere becomes epoch-metered + organizer-censorable via reader-auth.
   Private groups stay SpaceKey-e2e; DMs stay pure e2e.

## 7. Deferred (documented, deliberate)
- **Per-media content-epoch keys** (independent read-pricing of pictures/audio vs text): the single
  K_E already makes media reads censorable (blob bodies seal like any blind content); separate keys
  are a pricing refinement, deferred with the media-READ wallets staying plumbed-dark.
- **Media-read spends on view**: depends on the above.
- **DM read metering**: impossible by design (e2e) — and correctly so.
- **`stiq_attr` on npub-signed events**: not applicable (the signature is the attribution).

## 8. Delivery state (BUILT — all three sides, ships dark)
All green: client `tsc` 0 + `jest` 288 suites / 3195 tests + `eslint` 0 errors; relay `go build`/`go
vet`/`go test ./...` all pass (RejectCodesVersion → 4); issuer `node --check` + `npm test` pass.

- **Organizer** (`issuer/organizer-server.mjs`): `space-write` in `signKeyByPurpose`; `spaceWriteKey`
  minted under `STIQ_TOKEN_DOMAIN_SEP` as `space_write_token_key_*`; join-code `swk`;
  `/api/token-keys.spaceWritePubKey`; `.gitignore` glob `*_token_key_*` (also closes the media-key
  gap); reader-auth epoch binding now ENFORCED (±1 day).
- **Relay**: `space_write_issuer_public_keys` + `space_tokens_required` config;
  `gateSpaceTokens`/`checkAllSpendProofs` (all-proofs chain); `spaceContentKinds` {42,1311,9,11,12} +
  h-tagged kind-7; 1059 wrap gate; capability `space_tokens_required` + `media_write_domains`;
  `space_write` fingerprints. New `spacetokens_test.go` (14 cases).
- **Client**: `spaceWallet.ts` + `spaceProofs.ts` (all-proofs builder, tested); `DrawPurpose`
  gains `space-write`; swk plumbing (join/community/store/drawExchange); WalletHub
  (`stockAuxiliaryWallets` + `drawForWallet`, `connectForDraw` dep); space pre-sign hook on
  `Identity` (`spaceTokenTagsFor`); DM-wrap attach (`dmTokenAttach` → `mineGiftWrap`); media 4d
  (`routeMediaToken` + BlindSigner `mediaRouter`, `stiq_dom`); K_E space-read fallback lives in the
  existing seal path; per-space LEAVE rekey (`maybeRekeyOnMemberLeave`, owner-only, kick-dedup).
- **Deploy** (`deploy/stiq-up.sh`): §9b writes `space_write_issuer_public_keys`; new
  `STIQ_SPACE_TOKENS` env + §9d guarded activation (requires `STIQ_TOKEN_DOMAIN_SEP=1` + keys).

Everything is DARK: `space_tokens_required` + `media_write_domains` default off, so no client
attaches and admission is byte-identical until an operator runs the activation ladder (§6).
