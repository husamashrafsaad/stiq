# 05 — Cryptographic Soundness, Unlinkability & Security of Draw + Spend

**Lens:** adversarial security + cryptography. **Branch:** `worktree-token-pathway-analysis` (= master @fdff7ec).
**Verdict up front:** the cryptographic *core* is sound — RFC-9474 blind RSA is delegated to
Cloudflare's audited libraries (circl in Go, `@cloudflare/blindrsa-ts` in JS), all three sides
(client / issuer / relay) agree on the same suite, the blinding factor is CSPRNG-derived, domain
separation is enforced by distinct keys, and the relay is the authoritative double-spend arbiter with
a crash-durable spent-set. The findings below are **enforcement gaps, metadata linkability, and
hardening opportunities**, not breaks of the blinding math. Nothing I found lets a client forge a
token or lets the relay/organizer link a *spent* token back to a *draw* or an npub.

---

## 1. The scheme as implemented

### 1.1 Blind-RSA credential (the unlinkability primitive)
- **Suite:** `RSABSSA-SHA384-PSS-Deterministic` on **all three sides**:
  - relay verify: `membership/credential.go:21` (`Variant = blindrsa.SHA384PSSDeterministic`, cloudflare/circl), `credential.go:37 Verify`.
  - issuer sign: `issuer/organizer-server.mjs:355` (`RSABSSA.SHA384.PSS.Deterministic()`), blind-sign at `:1602`.
  - client blind/unblind: `client/src/onboarding/blindrsaReal.ts:25` (same lib), `blind()` `:59`, `finalize()` `:72`.
- **Keys:** 2048-bit RSA-PSS, one **distinct keypair per purpose** minted+persisted by the organizer
  (`organizer-server.mjs:1396 loadOrMintPurposeKey`, `signKeyByPurpose` map `:1563`). PSS salt = 48
  bytes (hash length), explicit at `organizer-server.mjs:1352` / `:1455`.
- **Blinding factor** `r`: fresh per token inside the Cloudflare lib, seeded from
  `crypto.getRandomValues`, which is the native CSPRNG installed by `react-native-get-random-values`
  **before** the subtle-crypto shim (`client/src/polyfills.js:89` then `:108`; `util/random.ts`). No
  weak/`Math.random` fallback — `randomBytes` throws if the CSPRNG is absent.
- **Enrollment is blind:** the organizer only ever sees `blindedToken`
  (`onboarding/exchange.ts:159`, `Enrollment.begin`), never the raw credential token.
- **Pure-JS SubtleCrypto shim** (`onboarding/webcryptoShim.ts`) backs only importKey/exportKey/digest/
  **verify** (EMSA-PSS-VERIFY, RFC 8017 §9.1.2) with constant-time tag compare (`:322`); the blinding
  math stays in the audited lib. The shim's `verify` is a *local* sanity check only — the relay
  re-verifies, so a shim bug is not a forgery vector.

### 1.2 Token = holder-bound BIP-340 key (P3)
The 32 token bytes ARE a secp256k1 x-only pubkey `Q`; the client keeps secret `q`
(`blind/holderProof.ts:43 newTokenKeypair`). The blind-RSA layer is byte-blind to this
(`drawExchange.ts:307`). Spending:
- **Token 0** signs the *event* with `q0`, so `event.pubkey == hex(Q0)` — the event's own BIP-340
  signature (verified by `RequireValidSignature`, `policy/signature.go`) is the holder proof
  (`blind/blindPost.ts:103` finalize with `q0`).
- **Tokens i≥1** each carry `['stiq_spend', sig_i]` = a schnorr sig by `q_i` over
  `sha256("stiq-spend-v1" || event.pubkey)` (`holderProof.ts:55 spendMessage`, `:69 spendProof`).
  Bound to `event.pubkey`, **not** `event.id`/content (avoids tag-in-preimage circularity).

### 1.3 Relay verification (authoritative)
`policy/membership.go RejectEvent:475` dispatches:
- **Feed blind path** `handleBlindPost:612`: kind gate → dedup by `TokenID=sha256(Q)` **before** RSA
  verify (`:642`, anti-CPU-DoS) → `VerifyAny(postingKeysForDomain(...), cred)` per distinct token
  (`:666`) → `checkHolderProof` **only if `holderProofRequired`** (`:692`) → `SpendAllForEvent(ids[:need], event.ID)` (`:700`).
- **Space path (channels/groups/DM wraps)** `gateSpaceTokens:875`: verifies against `spaceWriteIssuers`
  → `checkAllSpendProofs` (**always**, `:924/:944`) → spend. Every token needs an explicit proof
  (event signer is the npub / wrap ephemeral, never a token).
- **Domain separation is key-enforced:** `postingKeysForDomain` routes by the `stiq_dom` tag to
  distinct picture/audio issuers (`:379`); binding vs posting issuers separated (`SetBindingIssuers`/
  `SetPostingIssuers`). A token verifies **only** under its purpose key.
- **Spent-set:** `TokenID`-keyed, all-or-nothing, idempotent per event id (`store.go:270
  SpendAllForEvent`), **permanent (no TTL)** (`store.go:310 postingTTL=0`), Badger with
  `WithSyncWrites(true)` (`badgeropts/options.go:34-46`) — crash-durable before the relay acts.

### 1.4 Content epoch keys / read meter (dark in prod)
- K_E = `randomBytes(32)` per epoch, **independent** (no KDF chain), all past keys retained in a JSON
  sidecar (`issuer/contentEpochKeys.mjs:27,92`), volume-rotated (`recordPost:119`). Members unlock an
  epoch by spending a blind **read** token (`readUnlock.ts` → `contentEpochKeys.mjs:137 unlockEpoch`,
  read spent-set keyed on `sha256(token)` `:162`, verified against the dedicated **read** key
  `organizer-server.mjs:1455`).

### Security properties it is meant to provide
Unlinkability of draw↔spend and spend↔npub (blind RSA); one-more-unforgeability (can't mint tokens);
single-use (spent-set); holder-binding (only the drawer can spend a token — P3); domain separation
(a token spends only where it verifies); author-blindness for feed content (throwaway signer +
encrypted attribution); metered reading; relay-authoritative admission with client checks advisory.

---

## 2. Vulnerabilities & weaknesses

> Ranked by severity. Note the *core blinding math is sound*; these are enforcement/metadata issues.

### F1 — Holder-proof enforcement ships DARK on the feed blind path → in-flight bearer-token theft — **MED — CONFIRMED**
`holder_proof_required` defaults **false** (`membership.go:449-458`, `config/config.go:186`,
`relayapp/relay.go:64`); prod flags are "only `space_tokens_required`" (per project memory). With it
false, `handleBlindPost` **skips `checkHolderProof` entirely** (`membership.go:692`): it does **not**
check `token0 == event.pubkey` and **ignores** `stiq_spend` proofs. A feed blind token is therefore
effectively a **bearer** token again.
- **Attack:** a party who observes a valid `(stiq_token, stiq_sig)` pair *before* the honest post is
  admitted — a malicious mirror/relay in a federated setup, or a malicious member who receives the
  event first — strips it, attaches it to their own throwaway-key event with **no** proof, and races
  to spend it. The relay (dark) accepts it (RSA-valid, unspent), marking the token spent; the honest
  author's post is then rejected as `token_spent`. Grief / token theft / attribution confusion.
- **Capability required:** privileged receive position (mirror/relay) or first-receipt as a member.
  Single-use tokens only — **no** forgery, **no** deanonymization. Onion+single-relay deployments have
  no untrusted receiver, so the practical window is the *federated/mirrored* configuration.
- **Note:** clients already mint holder-bound tokens and emit the proofs (`blindPost.ts:95`), so this
  is a **pure SIGHUP config flip** to close. The prod-active **space path already enforces**
  (`checkAllSpendProofs`), so DMs/channels/groups are *not* exposed — only feed blind posts.

### F2 — Cross-relay double-spend is unprevented — **MED — CONFIRMED (acknowledged/deferred)**
The spent-set is **per-relay**; `BLIND_POSTING_HANDOFF.md:36` states "Cross-relay double-spend CRDT =
**deferred** (one relay for now)". In a multi-mirror/federated community the same token can be spent
once **per relay** (each has an independent Badger spent-set). Latent while single-relay (today), but
it becomes live the moment a community runs ≥2 writable relays — exactly when F1 also bites.

### F3 — Draws are mutually linkable into a stable pseudonymous profile — **MED — CONFIRMED (design-inherent)**
The organizer keys per-epoch quota on `credId = sha256(credToken)` (`organizer-server.mjs:1554`) and
the client presents the **same** `credToken`/`credSig` on **every** draw
(`drawExchange.ts:206,323`). `credToken` is the member's lifetime membership credential, shown
in-cleartext-to-organizer (inside the NIP-44) on every top-up. So the organizer can build a
**per-pseudonym behavioral profile**: how many post/read/media/**space-write** tokens, how often, at
what times.
- **Bounded:** enrollment is blind (§1.1), so `credId` is **not** tied to the enroll session, the
  invite, or the npub; and blind signing keeps it **unlinkable to spends**. This is *profiling of an
  anonymous pseudonym*, **not** deanonymization.
- **Residual risk:** the credId is a long-lived fingerprint; combined with Tor timing/volume
  correlation it is the main handle an adversarial organizer-who-is-also-the-relay has. A
  per-epoch rotating, blind-signed "draw show" would remove the cross-draw link; the current design
  trades it for simple quota accounting.

### F4 — Live purpose-key distribution is authenticated but not fingerprint-pinned — **LOW/MED — CONFIRMED**
`stiq:token-keys` (kind-30078) carries the swk/pk/rk/… issuer keys and is adopted live
(`onboarding/tokenKeys.ts`, gate `AppRuntime.ts:8781` requires `event.pubkey === activeOrganizerHex()`,
and the client verifies ingress signatures at `RelayClient.ts:1427`, so a hostile **mirror cannot
forge** it). But each key is validated only by `isPlausibleIssuerKey` — a **length bound**, not a
modulus/exponent check nor a `cid` fingerprint (`onboarding/join.ts:94-101`); contrast the *enrollment*
key, which **is** `cid`-pinned (`join.ts:104+`). Impact if the **organizer signing key is compromised**
(or a malicious organizer): fleet-wide substitution of purpose keys → members blind under the wrong
key → the honest relay rejects the tokens (verifies against its own configured keys) → **wallet-fill
DoS**, not forgery. The C5 gates (`drawExchange.ts:454-477`) already fail *cleanly* on a missing key,
but not on a *substituted plausible-but-wrong* key.

### F5 — Read-auth converts anonymous reads into attributed reads (by design) — **LOW — CONFIRMED (dark)**
Under `STIQ_READ_AUTH=1`, a read-purpose draw must carry a **member-signed reader-auth revealing the
npub** (`organizer-server.mjs:1526-1547`, epoch-bound ±1 day). This is the intended "censorable reads"
lever, **off in prod**, but it is a deliberate deanonymization of readers — flag so it is never enabled
without that understanding. (Posting/write draws never carry it — writing stays blind: `drawExchange.ts:70 isReadPurpose`.)

### F6 — Deterministic RSABSSA variant instead of Randomized — **LOW — THEORETICAL**
RFC 9474 §7 *recommends the Randomized variant* (prepends a 32-byte per-message randomizer) as
defense-in-depth against issuer-side / low-entropy edge cases; STIQ uses **Deterministic** everywhere
(`prepare()` is identity, `blindrsaReal.ts:63`). In practice this is **safe here**: tokens are
high-entropy (32-byte secp256k1 pubkeys / random enroll tokens), the blinding factor is fresh CSPRNG
(so unlinkability holds unconditionally), and cross-implementation interop is production-verified.
Deterministic is also *load-bearing* for the idempotent re-sign / quota-once design
(`organizer-server.mjs:1599`, `TOKEN_SYSTEM_HARDENING_HANDOFF.md:61`). Switching to Randomized would
be strictly more conservative but requires reworking idempotency — hence a note, not a demand.

### F7 — Stale/misleading salt-length comment in the shim — **LOW — CONFIRMED (doc nit)**
`webcryptoShim.ts:14` documents the lib calling `verify({saltLength:0})`, but the real PSS salt is
**48** (`organizer-server.mjs:1352/1455`). The shim reads `algorithm.saltLength` dynamically
(`webcryptoShim.ts:422`), so runtime behavior is correct and round-trip-tested — only the comment is
wrong. Fix the comment to avoid future "why is salt 0?" confusion.

### Verified NON-issues (strengths worth recording)
- **Client double-spend detection is correctly advisory**, relay authoritative. `doubleSpend.ts` /
  `spendWitness.ts` are *verify-never-trust*: `validSpentTokenIds` cryptographically re-checks every
  spend (`doubleSpend.ts:88-133`), witnesses re-derive the conflict locally and ignore their own
  winner/loser labels (`spendWitness.ts:87`), deterministic winner selection → no coordination needed,
  fail-closed on unverifiable input. A forged `Q_victim` tag cannot manufacture a conflict.
- **Attribution replay-safe:** attestation is a real signed event bound to the throwaway pubkey via a
  `bind` tag; `parseAttribution` rejects a mismatch (`attribution.ts:89`).
- **Unlinkability hygiene:** throwaway signer per post, timestamp coarsened+CSPRNG-jittered backward
  (`blindPost.ts:49 fuzzBlindCreatedAt`), draw/reply over throwaway keys + Tor + batch-draw
  decoupling draw-time from spend-time.
- **CPU-DoS resistance:** dedup-before-verify + `maxTokenPairsPerEvent=256` + strict `stiq_spend`
  count bound (weight-exempt tags can't be a free padding channel: `membership.go:682`, `:804`, `:949`).
- **Idempotent draw/read-unlock:** event-id dedup + deterministic re-sign, so Tor retries never burn
  quota (`drawExchange.ts` header, `contentEpochKeys.mjs:17`).

---

## 3. Hardening recommendations (prioritized)

1. **(F1) Turn on `holder_proof_required` (and `blind_required`) for any community using blind feed
   posts.** Clients already emit the proofs; this is a config flip that closes the bearer-token-theft
   window and makes the feed path match the already-enforcing space path. This is *the single most
   important* change and is nearly free.
2. **(F2) Before enabling multiple writable relays, ship the cross-relay spent-set reconciliation
   (CRDT/shared spent-set).** F1 and F2 compound in federation; do not advertise a second writable
   mirror until both are addressed.
3. **(F4) Fingerprint-pin live purpose keys** the same way the enroll key is `cid`-pinned: publish a
   per-purpose key fingerprint in the (signed) join code and reject a `stiq:token-keys` value whose
   hash doesn't match. Also validate the RSA modulus bit-length (≥2048) in `isPlausibleIssuerKey`.
4. **(F3) Consider per-epoch unlinkable draw tokens** (a rotating, blind-signed "draw credential")
   so the organizer cannot link a member's draws across epochs into one profile. Larger design change;
   weigh against the simplicity of credId quota accounting.
5. **(F6)** Track the RFC-9474 Randomized variant as a future migration; document the
   idempotency coupling so a switch doesn't silently break quota-once.
6. **(F5)** Gate `STIQ_READ_AUTH` behind an explicit operator acknowledgment that it deanonymizes
   readers. **(F7)** Fix the shim salt-length comment.

---

## 4. Cross-cutting notes for the synthesizer

- **The crypto core is not the weak point.** Blind-RSA, CSPRNG blinding, distinct-key domain
  separation, holder-binding *design*, and the authoritative durable spent-set are all sound and
  production-verified. Do not let downstream lenses report "blind RSA is broken" — it isn't. The real
  gaps are **enforcement flags left dark** (F1) and **federation not yet safe** (F2).
- **Two enforcement regimes coexist and must not be conflated:** the **space path**
  (`gateSpaceTokens`, prod-active via `space_tokens_required`) **always** enforces the full holder-proof
  chain; the **feed blind path** (`handleBlindPost`) enforces it **only under `holder_proof_required`,
  which is dark**. Any claim about "tokens are holder-bound" is true on the wire and true for space
  content, but **not enforced for feed posts in the default config**.
- **Unlinkability has two tiers:** (a) *spend↔npub / draw↔spend* — cryptographically unlinkable
  (blind RSA), the strong guarantee; (b) *draw↔draw* — **linkable** via the stable `credId` the
  organizer sees every top-up (F3). Overlaps the metadata/transport lens (Tor timing) and the
  organizer-trust lens.
- **Single point of catastrophic trust = the organizer Nostr signing key.** It gates live config,
  the roster, *and* (F4) the issuer keys clients blind under. Its compromise = fleet DoS + governance
  takeover (though still not token forgery, since the relay verifies against its own keys). Flag for
  the key-management/ops lens.
- **Content-key custody (`contentEpochKeys.mjs`)** keeps every past K_E forever server-side and has no
  forward secrecy at the organizer — inherent to a custodial read meter; relevant to the
  content-encryption lens, dark in prod.
- Cite `holder_proof_required`/`blind_required` default-false and the "one relay for now" deferral as
  the two config facts most likely to surprise a reader assuming the P3/federation story is fully live.
