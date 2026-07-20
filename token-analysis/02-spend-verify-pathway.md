# STIQ Token Economy — Spend / Verification Pathway (all kinds)

Scope: client selects a token → builds the spend proof/witness → attaches it to the outgoing event →
relay (or organizer) parses, checks domain/purpose, verifies the blind signature, enforces
double-spend, applies weight pricing → ACCEPT/REJECT. Traced end-to-end per kind. Branch
`worktree-token-pathway-analysis` @ master `fdff7ec`. Prod flag posture (per handoff memory): **only
`space_tokens_required` is ON**; blind_required, holder_proof_required, bytes_per_token, media, and
content_encryption/read_auth all ship dark. `space_tokens_required` in prod forces
`STIQ_TOKEN_DOMAIN_SEP=1` (`deploy/stiq-up.sh:1648`), so posting/binding keys are distinct in prod.

---

## 1. How it works today

### 1.0 Where verification actually happens (correcting the "5 kinds" framing)

Only **three** token kinds are verified/spent by the **relay**; the read kinds are verified by the
**organizer**; weight-pricing is not a separate token but a cost multiplier:

| Kind | Verifier | Verify fn | Double-spend store | Prod state |
|---|---|---|---|---|
| 1. Feed blind-post | relay | `handleBlindPost` (`membership.go:612`) | relay badger spent-set | dark (blind_required OFF) |
| 2. Space-write (channels/groups/DMs) | relay | `gateSpaceTokens` (`membership.go:875`) | relay badger spent-set | **LIVE** |
| 3. Media WRITE (pic/audio) | relay | `handleBlindPost` via `postingKeysForDomain` (`membership.go:379`) | relay badger spent-set | dark |
| 4. Read + media READ | **organizer** | `verifyReadToken` (`organizer-server.mjs:1453`) | **organizer** read spent-set (separate) | dark |
| 5. Weight-priced | both (cost only) | `TokenCost`/`chargeableSize` (`weight.go:90`) ↔ `tokenCost.ts` | n/a | dark (`bytes_per_token=0`) |

The relay's hook chain is fixed order (`relay.go:394-401`):
`signature → weight → membership(SPENDS) → organizer → ratelimit → group`. The signature-before-
membership order is a **pinned invariant** (`relay.go:376-384`) that makes the holder-proof "token 0 ==
event.pubkey needs no explicit proof" shortcut sound.

### 1.1 Feed blind-post tokens (kind 1/7/1111/1018/1068/1222/1244/30023/30351)

**Client** (`blindPost.ts:80 assembleBlindEvent`): event is signed with `tokens[0].secret` (q0) so
`event.pubkey == hex(Q0)`. Each token i≥1 carries one positional `['stiq_spend', base64(sig_i)]` where
`sig_i = schnorr.sign(sha256("stiq-spend-v1" || event.pubkey_bytes), q_i)` (`holderProof.ts:55-71`).
Wire layout: all `stiq_token`/`stiq_sig` pairs, then all `stiq_spend`, then `stiq_attr`.

**Relay** (`handleBlindPost`, `membership.go:612`):
1. kind allow-list + `isBlindContentKind` gate (`:613-626`) — a token on a non-blind kind is rejected
   `[kind_not_permitted]` (closes rate-limit/moderation evasion by tokenizing attributed kinds).
2. `need = TokenCost(event, bytesPerToken)` (`:630`).
3. dedup by `TokenID` **before** any RSA verify (`:642-651`) + `maxTokenPairsPerEvent=256` cap
   (`:654`) — bounds RSA-PSS CPU DoS from repeated/padded tokens.
4. `VerifyAny(postingKeysForDomain(blindDomain(event)), cred)` RSA blind-sig verify per distinct token
   (`:663-670`); any bad pair ⇒ `[token_invalid]`.
5. `len(ids) < need` ⇒ `[token_insufficient]` (`:671`).
6. `spendTagCount(event) > len(creds)-1` ⇒ `[holder_proof_invalid]` (`:682`) — bounds the weight-exempt
   `stiq_spend` free-byte channel even in dark mode.
7. if `holderProofRequired`: `checkHolderProof` (`:796`) — token0==event.pubkey (raw bytes), each i≥1
   schnorr-verifies positionally; strict `len(proofs)==len(creds)-1`.
8. `store.SpendAllForEvent(ids[:need], event.ID)` (`:700`) — atomic all-or-nothing spend.

### 1.2 Space-write tokens (kind 42/1311/9/11/12, h-tagged 7, DM wrap 1059)

**Client** (`spaceProofs.ts:35 buildSpaceTokenTags`): event stays **npub-signed** (or the DM wrap's
ephemeral key) — **no token equals event.pubkey**, so **every** token carries a proof
(`len(proofs)==len(tokens)`, the "all-proofs" chain). `AppRuntime.spaceTokenTagsFor` (`:2525`) computes
`need` then `spendSpaceTokens` (draws over Tor + one retry) then `buildSpaceTokenTags`. DM wraps go
through `dmTokenAttach` (`:2608`) bound to the wrap's ephemeral pubkey.

**Relay** (`gateSpaceTokens`, `membership.go:875`), routed **before** the blind branch
(`RejectEvent:522`):
1. `!hasToken` ⇒ `[space_token_required]` iff `spaceTokensEnforced()` (needs BOTH the flag AND keys,
   `:846-852`), else admit (dark).
2. snapshot `spaceWriteIssuers` + `bytesPerToken` under RLock (`:885-888`); empty keys ⇒
   `[kind_not_permitted]` (no fallback — a space token is a strict distinct domain).
3. dedup + cap + `VerifyAny(spaceWriteIssuers, cred)` (`:900-919`).
4. `checkAllSpendProofs` (`:944`): strict `spendTagCount == len(creds)` AND `len(proofs)==len(creds)`,
   every proof schnorr-verifies positionally over `spendMessage(event.pubkey)`.
5. `SpendAllForEvent(ids[:need], event.ID)` (`:927`), THEN `admitAttributed` (bound-npub tail) still
   runs (`RejectEvent:526`) — tokens are **additive**, never a membership bypass.

The two chains cannot be confused: `handleBlindPost` verifies only against posting/media keys,
`gateSpaceTokens` only against space keys; the N-1 vs N proof-shape differ; and RejectEvent routes each
kind to exactly one gate.

### 1.3 Media WRITE tokens (kind 30351 with `stiq_dom=picture|audio`)

Same `handleBlindPost` path; only the key set changes: `postingKeysForDomain(blindDomain(event))`
(`membership.go:379`) routes a `stiq_dom`-claiming blob to `pictureWriteIssuers`/`audioWriteIssuers`,
**falling back to posting keys** when that domain's issuers are unset (`:390`). `blindDomain` honors
only the first recognized `stiq_dom` value (`:396`, anti-padding). Client side: `AppRuntime` media
router (`:2618`) only attaches `stiq_dom` when the relay **advertises** that domain (`media_write_domains`).

### 1.4 Read + media-READ tokens (kind 9026/9027) — organizer-verified, NOT relay-verified

The relay only PoW-gates the mailbox: `RejectEvent:506` → `handlePoW(enrollDifficulty)`. **Store-and-
forward, no signature/spent check.** The **organizer** verifies: `readUnlock.ts` sends the token to the
mailbox; `organizer-server.mjs verifyReadToken` (`:1453`) RSA-verifies against `readKey.pub`; a
**separate organizer read spent-set** (content-key custody, `:1462`) enforces one epoch-unlock per
token; on success returns K_E in a signed 9027. Censorable-reads adds a per-draw reader-auth
(`:1526-1547`). So read double-spend is **organizer-authoritative + client**, never the relay.

### 1.5 Weight-priced tokens (cost multiplier)

`TokenCost = max(1, ceil(chargeableSize/bytesPerToken))` (`weight.go:90`). `chargeableSize`
(`weight.go:67`) = `len(content)` (UTF-8 bytes) + every tag element (+1/elem) **excluding**
`stiq_token`/`stiq_sig`/`stiq_spend` (the circularity trap — proofs never self-price). Client
`tokenCost.ts:40 chargeableWeight` mirrors this **byte-for-byte** (UTF-8, same exclusions); parity is
pinned for feed shapes by `tokenCost.test.ts ↔ weightprice_test.go`. `bytesPerToken<=0` (prod default)
⇒ always 1 token/event.

### 1.6 The double-spend / nullifier scheme (the core answer)

- **Authoritative store = the RELAY** (not client-only), for kinds 1/2/3. Impl: a dedicated Badger DB
  (`spentset_badger.go`) opened at `<data_dir>/spent`, key = `"spent:" + TokenID`.
- **Nullifier** = `TokenID = hex(sha256(token_bytes))` (`credential.go:31`). The token bytes are the
  32-byte BIP-340 x-only pubkey Q, so `TokenID = sha256(Q)` — **identical on client
  (`doubleSpend.ts:41`) and relay**. **ONE global namespace** — no domain/purpose/community/epoch
  segmentation in the key.
- Value = 8-byte day-epoch prefix + optional owner `eventID` (`spentset_badger.go:69-73`).
- **Atomicity**: `spendOwned` (`:60`) writes the whole batch in one badger txn; intra-batch dup ⇒
  `ErrTokenSpent`; a lost write-write race retries (≤16) so exactly one event wins
  (`:78-124`). Exact-event retry is **idempotent** (owner==eventID ⇒ nil) → lost-OK-frame safe.
- **Cross-kind / cross-domain / cross-community replay: PREVENTED** — the shared TokenID namespace
  means a token spent as a post cannot be reused as a space/binding/media token (same bytes ⇒ same key
  ⇒ already-spent), and distinct issuer keys per domain stop a token from verifying under the wrong
  gate anyway.
- **After restart**: badger persists ⇒ **no replay**. DataDir-less relays use the in-memory `MemStore`
  + JSON (`store.go:245-304`); a truly ephemeral relay (`membership_file==""`) loses the spent-set on
  restart (replay possible) — not prod (prod sets DataDir).
- **Bound?** No. `postingTTL()` returns **0 = permanent** (`store.go:306-310`); TTL is applied only
  when `>0` (`spentset_badger.go:109`). The spent-set is **unbounded, never pruned**.
- `doubleSpend.ts`/`spendWitness.ts` are **advisory client feed-hygiene only** (the P4 double-spend
  witness, verify-never-trust) — NOT the enforcement mechanism.

---

## 2. Gaps, bugs, and risks

**F1 — Incomplete SIGHUP key reload: media/posting/binding issuer keys are start-only while their
capabilities advertise from live config. [HIGH, THEORETICAL/latent — CONFIRMED in code]**
The exact advertise-vs-enforce divergence that bricked space-writes, **left unfixed for every other
domain.** `Reloader.Apply` (`relay.go:55-92`) reloads issuer keys via **only**
`UpdateSpaceWriteIssuers` (`:80-86`). `SetPictureWriteIssuers`/`SetAudioWriteIssuers`/
`SetPostingIssuers`/`SetBindingIssuers` are called **only in `New()`** (`relay.go:259-294`; the field
docs say "Set once at construction; never mutated"). But `capabilities.go` builds
`media_write_domains` (`:122-129`) and `token_domain_sep` / `issuer_key_fingerprints.posting`
(`:88-95`) from the **live** `reloader.Config()`.
*Failure scenario*: an operator adds `picture_write_issuer_public_keys` + `media_tokens_enabled=true`
and activates via the dashboard's config-write + **SIGHUP** (no full restart — the same
`/api/activation`→SIGHUP path the space-write activation used). Capabilities now advertise
`media_write_domains:["picture"]`; clients draw+attach picture-write tokens with `stiq_dom=picture`; the
relay's `pictureWriteIssuers` is still `nil`, so `postingKeysForDomain("picture")` falls back to posting
keys → **every media post rejected `[token_invalid]`**. Same for a posting/binding **key rotation** done
via SIGHUP. Only space-write got the `Update*` treatment. *Fix*: mirror the space-write fix — re-parse
+ `Update*` picture/audio/posting/binding keys in `Apply`, and mutex-guard those setters.

**F2 — Space/DM tokens are SPENT before ratelimit and GroupGuard, so honest bursts and role failures
burn tokens with no post. [MEDIUM, CONFIRMED — prod-live]**
Hook order (`relay.go:394-401`) runs membership (which spends in `gateSpaceTokens:927`) **before**
ratelimit and group. Attributed space content carrying a token is **not** limiter-exempt
(`ratelimit.go:224 isBlindPost && !isAttributedSpaceContent`), so a member posting past the per-channel
window (1311/9/11/12) or global-DM window (1059) has each over-cap message's space token spent at the
membership gate and then rejected by the limiter — token permanently burned (badger TTL 0), message not
sent. Same for a message GroupGuard later refuses (self-acknowledged, `membership.go:872-874`). The
blind feed path is exempt so it never burns this way. Confirmed by `ratelimit_test.go`
TestSpaceTokenContentStillRateLimited. *Fix*: run the limiter before the token spend for token-bearing
space kinds, or skip-spend/refund when a later hook rejects, or drop the rate window for token-bearing
space content (the token budget already meters it).

**F3 — Double-spend spent-set is unbounded and never pruned. [MEDIUM, CONFIRMED-by-design]**
`postingTTL()`=0 (`store.go:306-310`); binding tokens are also permanent. Every posting/space/media/
binding token ever spent is retained forever in badger. Correct (tokens don't expire, so a pruned
record re-opens a double-spend) but grows without bound → slow disk-exhaustion on a long-lived,
high-volume community. *Fix*: epoch-bind tokens (per-epoch issuer keys) so records can TTL after the
epoch closes — the code is deliberately one line from enabling it.

**F4 — Weight-pricing parity is unverified for space/DM shapes; safe only because `bytes_per_token=0`.
[LOW-MED, THEORETICAL]**
Client prices space content (`AppRuntime.ts:2529`) and DM wraps (`:2613`) from `unsigned.tags`/
`weighable` **before** the token tags exist; the relay prices the final event (`chargeableSize`). Parity
holds only if those exactly equal the final event's non-token tags. Feed shapes are pinned by a shared
vector; **space/DM shapes have no equivalent cross-impl vector**, and the DM `weighable` must match a
non-deterministic sealed wrap. If they diverge once weight-pricing is enabled, honest large space/DM
writes are rejected `[token_insufficient]`. Moot in prod (`bytes_per_token=0` ⇒ need==1). *Fix*: add a
space + DM weight-parity vector before flipping `bytes_per_token>0`.

**F5 — Domain confusion (posting-token-as-binding-credential, finding #16) is closed only by config, and
the invariant lives in a bash script, not the relay. [LOW, CONFIRMED-config-gated]**
`bindingKeys()`/`postingKeys()` both fall back to the general `issuers` when their dedicated lists are
empty (`membership.go:315-337`). With no domain sep a valid posting token verifies as a 9011 binding
credential (sybil) and vice-versa. Prod is safe because `deploy/stiq-up.sh:1648` forces
`STIQ_TOKEN_DOMAIN_SEP=1` under `space_tokens_required`, wiring distinct keys — but the **relay itself
does not refuse** `space_tokens_required`/`blind_required` when binding/posting issuers aren't distinct.
An operator who enables enforcement without domain-sep (bypassing the script) re-opens the hole.
*Fix*: have the relay reject that config combination at load.

**F6 — In prod only space content is hard-enforced; feed/media/read economics are advisory. [LOW,
CONFIRMED — posture note]**
`blind_required=OFF` ⇒ `membership.go:546-549` only rejects tokenless blind kinds when the flag is on,
so a bound-npub (or patched) client can publish feed kinds (1/7/1111/…) **tokenless** via
`admitAttributed`. The per-post anti-spam budget for the feed is opt-in until `blind_required` flips.
Not a bug (documented dark rollout) but material: the spend/verify pathway is fully built yet mostly
dormant — space writes are the only kind actually metered today.

### Verified-sound (explicit non-findings)
- Holder-proof binds to `event.pubkey` (fixed before any tag), not `event.id` → no tag-in-preimage
  circularity; `SPEND_DOMAIN="stiq-spend-v1"` byte-identical both sides; positional O(n) verify (no
  any-proof-matches-any-token search DoS); token-0 shortcut sound because signature hook precedes
  membership (pinned by `TestHolderProofHookOrderInvariant`).
- Dedup-before-verify + `maxTokenPairsPerEvent` + `spendTagCount` strict bound close the RSA-verify CPU
  DoS and the weight-exempt free-byte channel.
- `ParseIssuerKeys` (`config.go:294`) refuses RSA modulus <2048 and any exponent ≠ 65537 (no
  weak-key/downgrade).
- Reject codes are **specific and versioned** (`RejectCodesVersion=4`): `[token_invalid]` (re-draw),
  `[token_spent]` (discard+redraw), `[token_insufficient]` (redraw more), `[space_token_required]`
  (attach), `[holder_proof_invalid]`, `[token_malformed]` — enough for the client to choose
  retry vs re-draw vs give-up.
- `SpendAllForEvent` idempotent-by-eventID retry → lost-OK-frame safe; all-or-nothing + intra-batch dup
  rejection make weight-pricing un-gameable by presenting one token N times.
- No cross-domain spend bypass found: a space token on a feed kind (or vice-versa) fails on key routing
  AND proof-shape.

---

## 3. Better practices / smoother-system recommendations (prioritized)

1. **(F1) Make issuer-key reload complete and symmetric.** Add picture/audio/posting/binding key
   re-parse+`Update*` to `Reloader.Apply` and mutex-guard the setters, exactly like space-write. This
   is the single highest-leverage fix: it removes the recurring "advertise-vs-enforce" footgun for
   every remaining domain, not just space. Add a capabilities_test asserting that after `Apply` the
   advertised fingerprint set == the enforced key set for **every** domain.
2. **(F2) Reorder or refund the space-token spend around the rate limiter/GroupGuard.** Simplest:
   short-circuit the limiter/guard *before* the membership token spend for token-bearing space kinds, so
   a token is never burned on an event that a later hook rejects. Otherwise surface `[token_spent-but-
   rejected]` distinctly so the client can refund the wallet optimistically.
3. **(F3) Epoch-bind tokens and enable spent-set TTL** so the double-spend store is bounded. Ties into
   the holder_proof/K_post rotation story already in flight.
4. **(F5) Enforce the domain-sep invariant in the relay**, not only in `stiq-up.sh`: refuse to enable
   `space_tokens_required`/`blind_required` when binding/posting issuers equal the general issuers.
5. **(F4) Add space + DM weight-parity test vectors** before any `bytes_per_token>0` flip; make the DM
   `weighable` provably equal the finalized wrap.
6. **Consider a self-check on boot/reload**: log a hard warning when a capability is advertised
   (`media_write_domains`, `space_tokens_required`, `token_domain_sep`) but the corresponding enforced
   key set is empty — turns silent divergence into an operator-visible error.

---

## 4. Cross-cutting notes for the synthesizer

- **The relay is the double-spend authority for write tokens (kinds 1/2/3); the organizer is the
  authority for read tokens (kind 4).** Any "one spent-set" mental model is wrong — there are two, keyed
  identically (`sha256(token)`) but held by different parties and never reconciled. The organizer read
  spent-set is single-process JSON+custody, a different reliability class than the relay badger DB.
- **The swk root-cause bug (space-write key only in the join code) is the SAME class as F1.** It was
  fixed for space-write on both ends (client live-adopts `stiq:token-keys`; relay SIGHUP-reloads space
  keys). **F1 is the identical bug still latent for media/posting/binding** — the fix pattern already
  exists; it just wasn't applied symmetrically. Flag the asymmetry loudly: it will bite whoever
  activates media or rotates the posting key via the dashboard's SIGHUP path.
- **Prod today only hard-enforces space writes.** Feed/media/read token gates are wired end-to-end but
  dark. Any claim about "the token economy protecting the feed" is aspirational until `blind_required`
  flips. This interacts with other agents' scope: the draw side may be minting posting/read tokens the
  relay never actually requires yet.
- **`token_domain_sep` is a cross-cutting coupling**: it changes which key the organizer signs each
  purpose under (`organizer-server.mjs:1440`) AND which keys the relay/deploy wires. The prod invariant
  "space_tokens ⇒ domain_sep" (bash-enforced) means posting/binding/space keys are all distinct in prod
  — good — but the relay trusts the operator to keep `config.json` issuer keys byte-identical to the
  organizer's live signing keys. Drift = every affected write bricks with `[token_invalid]`.
- **Weight-pricing parity (F4) and the spent-set unboundedness (F3) both become live only when their
  dark flags flip** — worth a coordinated "activation checklist" deliverable in the synthesis.
