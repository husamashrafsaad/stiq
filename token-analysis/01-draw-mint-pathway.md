# Lens 01 — The DRAW / MINT pathway (token acquisition), all 5 kinds

Branch `worktree-token-pathway-analysis` @ `fdff7ec` (== master). Scope: how a client
obtains signed tokens end-to-end (request → blind → transport → issuer signs → response →
unblind → verify → store) for every token kind, and where the kinds diverge.

Primary files read: `client/src/blind/drawExchange.ts` (+`.test.ts`),
`blindTokenSource.ts`, `blindSigner.ts`, `protocol.ts`, `holderProof.ts`, `wallet.ts`,
`spaceProofs.ts`, `spaceWallet.ts`, `mediaWallets.ts`, `readWallet.ts`, `readUnlock.ts`,
`tokenCost.ts`; `client/src/onboarding/tokenKeys.ts` (+`.test.ts`), `community.ts`,
`blindrsa.ts`, `blindrsaReal.ts`; `client/src/app/AppRuntime.ts` (draw/stock/wallet);
`issuer/organizer-server.mjs` (draw/mint), `issuer/mailbox.mjs` (transport),
`issuer/draw_concurrency_test.mjs`, `draw_idempotency_test.mjs`, `token_domain_sep_test.mjs`.

---

## 1. How it works today

### 1.1 The one shared mint core

ALL non-read token kinds (post, space-write, picture-write, audio-write) — and the read
kinds too — are minted by ONE function, `runTokenDraw` in `drawExchange.ts:443`. It is a
blind-RSA round trip (`RSABSSA-SHA384-PSS-Deterministic`, `blindrsaReal.ts:25`, matching the
Go relay's circl verifier) over the organizer **mailbox** (Nostr kind **9024** request /
**9025** response, `contracts` `KIND_DRAW_REQUEST/RESPONSE`), retried across fresh Tor
sockets. The **enrollment credential** (K_enroll, blind-signed at join) is the authorization;
the blind tokens are the product. Read tokens use the same function with `purpose:'read'`,
then spend one token in a second round trip (`runReadUnlock`, kind 9026/9027) to fetch K_E.

Happy path (posting draw, the reference):

1. `AppRuntime.drawTokens(connect, count=100)` (`AppRuntime.ts:2320`) resolves the active
   community + credential + epoch and calls `runTokenDraw` with `community.{issuerPublicKey,
   postIssuerPublicKey, readIssuerPublicKey}`, `powDifficulty=caps.enrollPow`,
   `capsSchemaVersion` (`AppRuntime.ts:2337‑2366`).
2. `runTokenDraw` (`drawExchange.ts:443`): checks `organizerPubkey` (445), the **read-gate**
   (454‑460) and **write-gate** (470‑477), and `count<=0` (478).
3. `prepareSession` (`drawExchange.ts:291`): for each of `count` tokens →
   `newTokenKeypair()` mints a BIP-340 x-only pubkey `Q` + secret `q`
   (`holderProof.ts:43`); `blindRsa.blind(tokenIssuerKey, Q)` (309) where
   `tokenIssuerKey = issuerKeyForPurpose(community, purpose)` (300) =
   *purpose key ?? `issuerPublicKey`* (`drawExchange.ts:95‑97`). Yields the JS thread every
   6 blinds (312, `BLIND_YIELD_EVERY`). Builds the NIP-44 request payload
   `{credToken, credSig, epoch, blinded[], replyPubkey, purpose, readerAuth?}` (323), mines
   PoW (`mineEventPow`, 339), finalizes with a **throwaway** `reqSk` (352); reply addressed
   to a **second throwaway** `replySk` (321).
4. Per attempt (492‑526, default `DEFAULT_ATTEMPTS=4`, `DEFAULT_BACKOFF_MS=3s`,
   `DEFAULT_ATTEMPT_TIMEOUT_MS=45s`): `connect()` a fresh socket, `runOneAttempt` (366)
   subscribes `{kinds:[9025], '#p':[replyPubkey]}` and (re)sends the SAME request on open
   (435‑438). On a 9025: verify org signature + `pubkey===organizer` (394), NIP-44 decrypt
   (397); an `error` → `cap` (recoverable) or fatal (403‑406); `sigs` → `blindRsa.finalize`
   each (412) → `Token{token:Q, sig, secret:q}` (413).
5. Deposit whole batch: `wallet.add(epoch, tokens)` (`wallet.ts:242`), then
   `drainPendingPosts()` (`AppRuntime.ts:2371`).

Organizer mint (`organizer-server.mjs` `drawTokensForMember`, 1499):

- malformed/oversize guards (1501‑1514, `blinded.length > TOKENS_PER_EPOCH` → error+`cap`);
  `verifyCredential` against **K_enroll** (1516, RSA-PSS saltLength 48, #79);
- **read-auth gate** only for `READ_PURPOSES` under `READ_AUTH` (1526‑1547): verify a
  member-signed reader-auth (kind 9028), ±1-day epoch freshness, `isReadRevoked`;
- epoch derived from **the organizer's clock, never the client's** (1553); `credId =
  sha256(credToken)` (1554); `reqHash = sha256(JSON.stringify(blinded))` (1559);
- `signKey = signKeyByPurpose[purpose] || postKey.priv` (1563‑1572);
- **global mutex** `withDrawLock` (1493, 1576): `loadDraws` (whole file) → dedup by
  `reqHash` in `state.seen` (1580) → request-count cap `maxDrawsPerEpoch` (1587) → token
  quota `TOKENS_PER_EPOCH` (1590) → deterministic `suite.blindSign` per token (1602) →
  commit `used += n`, `seen.push(reqHash)`, prune stale epochs, `saveDraws` (1605‑1613).

Transport (`mailbox.mjs`): dedup by **event id** *before* decrypt (`shouldProcess`, 438/133);
`maxConcurrent` load-shed *before* marking seen (432); `handleDraw` (327) → `sendResponse`
(371) mines a PoW'd, NIP-44'd, `expiration`-tagged 9025 and `responsePublisher.publish`
**waits for the relay's OK frame** (382 → 55‑103, `RESPONSE_ACK_TIMEOUT_MS`). On a delivery
failure the dispatcher **releases the seen claim** (446‑451) so the client's same-id resend
is re-processed; the reqHash quota dedup then prevents a double-charge. Seen ids persist only
after the relay ACKs (441‑445).

### 1.2 Key distribution (how the blinding key reaches the client)

- Join code / community code carry the enrollment key (`issuerPublicKey`) and, under domain
  separation, the seven compact purpose keys `pk/rk/pwk/prk/awk/ark/swk`
  (`community.ts:150‑190`).
- **Live convergence**: `publishTokenKeys` (`organizer-server.mjs:3054`) broadcasts a
  kind-30078 `d=stiq:token-keys` doc with all 7 public keys **on boot** — but **only if
  `TOKEN_DOMAIN_SEP`** (3055). Client adopts via
  `handleIncomingEvent → applyOrgConfig(TOKEN_KEYS_D_TAG) → parseTokenKeysEvent`
  (`AppRuntime.ts:8684‑8693`, `tokenKeys.ts:61`), gated on `event.pubkey===organizerHex`
  (`AppRuntime.ts:8784`), `isPlausibleIssuerKey` per key (fail-closed, `tokenKeys.ts:74`),
  and a session anti-rollback watermark keyed `(pubkey|d)` (`AppRuntime.ts:8800`,8811).
- The wallet is siloed to one issuer key via `walletKeyFingerprint` (`wallet.ts:100`); a
  key rotation/cutover discards the now-unspendable batch on next load (`reconcileKey`,
  `wallet.ts:364`), fingerprints bound in `loadActiveCommunityPolicy`
  (`AppRuntime.ts:3109‑3142`).

### 1.3 Per-kind divergence

| Kind | purpose | issuer key (client field / join) | batch | draw trigger | draw-time guard |
|---|---|---|---|---|---|
| **Feed post** | `post` | `postIssuerPublicKey` / `pk` | `DRAW_BATCH=100` | proactive on connect + low-water(15) refill + on-exhaustion retry (`feedSigner`, `AppRuntime.ts:2232‑2299`) | **none at draw time** — only C5 relay-fingerprint block (schema-gated OFF today) |
| **Space-write** | `space-write` | `spaceWriteIssuerPublicKey` / `swk` | `SPACE_DRAW_BATCH=50` | proactive `stockAuxiliaryWallets` (2409) if `spaceTokensRequired` + on-demand `spendSpaceTokens` (2541) | **write-gate** (`drawExchange.ts:470`) |
| **Picture/Audio write** | `picture-write`/`audio-write` | `picWrite…`/`audWrite…` / `pwk`/`awk` | `MEDIA_DRAW_BATCH=25` | proactive `stockAuxiliaryWallets` (write domains only, 2419‑2425) | write-gate |
| **Picture/Audio read** | `picture-read`/`audio-read` | `picRead…`/`audRead…` / `prk`/`ark` | — | **NO draw/spend path wired** (only fingerprint bound, 3130/3132) | read-gate (unreached) |
| **Content read** | `read` | `readIssuerPublicKey` / `rk` | `READ_DRAW_BATCH=25` | **lazy** — first `unlockContentEpoch` when wallet empty (2696‑2743), then `runReadUnlock` spends 1 → K_E | **read-gate** (`drawExchange.ts:454`) + C5 read-gate |
| **Weight-priced** | n/a | n/a | n/a | not a draw concept — `tokenCost` (`tokenCost.ts:70`) changes how many tokens a **spend** consumes; draw counts are fixed | n/a |

Prod today: only `space_tokens_required` enforced (media/read/content-encryption OFF), so in
practice the live draw domains are **post + space-write**, both under whatever keys
`TOKEN_DOMAIN_SEP` selects.

### 1.4 Reliability model (why it survives Tor)

`prepareSession` builds the request + reply key **once** and every attempt replays them
(`drawExchange.ts:493`). Recovery is dual: (a) a **lost request** is re-sent → the mailbox
`seen` set (event id) hasn't seen it → processed once; (b) a **lost response** is recovered
by re-subscribing with the same reply key → the relay replays the **stored** 9025. The
organizer charges the quota once (reqHash dedup, deterministic re-sign). Concurrency across
credentials is made safe by ONE **global** mutex (`draw_concurrency_test.mjs` proves a
per-credential lock is insufficient because `loadDraws/saveDraws` rewrite the whole file).
Idempotency invariants are pinned in `draw_idempotency_test.mjs`. This layer is **well built**.

---

## 2. Gaps, bugs, and risks

### #1 — Per-epoch TOKEN budget is SHARED across all purposes  — HIGH — CONFIRMED
`organizer-server.mjs:1553,1579,1590,1606`. Draw state is keyed `(credId, epoch)` only —
`perCred[ep] = {used, seen}`, `state.used += blinded.length` — with **no purpose dimension**.
`TOKENS_PER_EPOCH` defaults to 1000 (`:56`). The client draws each purpose with an
**independent** batch (post 100 + space 50 + picture 25 + audio 25 + read 25) and independent
low-water refills, with zero awareness they draw from one shared budget.

Failure scenario (inputs → wrong outcome): operator lowers `STIQ_TOKENS_PER_EPOCH` to 200 to
throttle abuse while `space_tokens_required` is on. An active member's posting refills
(proactive 100 + a low-water 100) consume all 200. Their next channel/DM/group send triggers
`spendSpaceTokens` → a space draw that the organizer answers with `cap:0` (quota spent) →
`runTokenDraw` resolves to an **empty** draw (valid result, `drawExchange.ts:533‑535`) →
`spendSpaceTokens` throws `"out of space tokens (organizer allowance spent) — message not
sent"` (`AppRuntime.ts:2558`) — **though the member has never sent a single space message.**
A misattributed hard brick. Reachable even at the 1000 default for a heavy poster/voter (each
spends ≥1 token; weight-priced media spends more). The swk-class key fix converges KEYS but
does nothing about this BUDGET coupling.

### #2 — Per-epoch REQUEST-count cap is SHARED across purposes + refills — HIGH — CONFIRMED
`organizer-server.mjs:1586‑1589`, `mailboxPolicy.maxDrawsPerEpoch` default **16** (`:88`).
Every *distinct* blinded batch — any purpose, any low-water refill, any proactive sweep —
consumes one of 16 slots per credential per epoch; only same-batch retries are exempt.
`stockAuxiliaryWallets` alone fires up to 3 requests/sweep (space + 2 media, `:2417‑2424`)
plus the posting `drawTokens`, and each domain's low-water dip fires another.

Failure scenario: a member active across post + space + media, hitting each domain's
low-water line a few times across a day (or a flaky-Tor day where abandoned draws each burn
a slot — see #5), reaches 16 distinct requests. Every further draw of ANY purpose then returns
`cap:0` (request-cap, `:1588`) → client treats it as an empty draw → no wallet can refill →
all writes fail as "exhausted" until the epoch (UTC day) rolls. Silent-ish and cross-domain.

### #3 — `post` has NO draw-time mis-blind guard; the swk failure class is still open for `pk` — MED — CONFIRMED
`runTokenDraw`'s write-gate explicitly excludes post: `drawPurpose !== 'post'`
(`drawExchange.ts:471`). The only thing that catches a post mis-blind is
`verifyCommunityProvisioning`, which **hard-blocks only when
`caps.schemaVersion >= CAPS_SCHEMA_PURPOSE_FINGERPRINTS`** (`AppRuntime.ts:3196,3220`);
today's `schemaVersion` 0 makes it **advisory-only** (`:3222`), and at caps fallback
`purposeKeyFingerprints` is empty so nothing is checked.

Failure scenario (identical failure class to the swk bug, for the POST domain): organizer has
`TOKEN_DOMAIN_SEP` on (signs posting tokens under K_post); a member is missing `pk` (enrolled
from a short/older code, or a newly-added key not yet converged) and the relay does not
advertise a posting fingerprint at a guaranteeing schema. Client blinds posting tokens under
**K_enroll** (fallback, `drawExchange.ts:96`), organizer signs under **K_post** →
`finalize()` throws → `runOneAttempt` returns `{kind:'error', 'could not unblind tokens'}`
(`:416‑418`) → **FATAL, non-retryable** → posting wallet never fills → every feed post
silently fails. Recovery only when the `stiq:token-keys` doc lands. The write-gate deliberately
cannot cover post (in a single-key community K_enroll *is* the legitimate post key), so this
domain depends entirely on the schema-gated C5 signal + live token-keys. Note the wallet
fingerprint self-heal cannot help — the draw dies at `finalize()` before any token reaches
the wallet.

### #4 — The write-gate (the swk-class fix) is UNTESTED — MED — CONFIRMED
`drawExchange.test.ts` has no test for `purpose:'space-write'`/`'picture-write'` with
`hasDomainSepKeys()` true and the purpose key absent (grep for `space-write`/`write-gate` →
none; only the read-gate and post/read fallbacks are covered, lines 547‑676). The exact
regression that bricked every channel/group/DM write once `space_tokens_required` went on has
no unit test pinning the fail-clean behavior at `drawExchange.ts:470‑477`.

### #5 — "Organizer processed, client abandoned" slow-drains quota + request-slot — MED — CONFIRMED
If all `attempts` time out on a draw the organizer DID process (charged reqHash, counted the
request, published a 9025 the client's sockets kept missing), `runTokenDraw` returns
`{ok:false, timedOut:true}` (`:528`). The stored 9025 is replayable only within retries of the
**same** session; the next low-water refill mints a **fresh** batch (new reqHash) → a new
quota + request charge. Over a sustained bad-Tor stretch this drains both the token quota (#1)
and the 16-request cap (#2) for zero usable tokens. Mitigated by relay-replay within a call
and generous defaults, but there is no cross-call resume of an unresolved session.

### #6 — media-read draw path is incomplete/dead — LOW-MED — CONFIRMED
`picture-read`/`audio-read` wallets are constructed (`mediaWallets.ts:82`) and fingerprint-
bound (`AppRuntime.ts:3130,3132`), but nothing ever draws or spends them —
`stockAuxiliaryWallets` stocks only WRITE domains (`:2419‑2425`) and there is no
`drawForWallet(..., 'picture-read', ...)` anywhere. A future media-unlock consumer that
assumes these are stocked will find them empty with no proactive fill (unlike content-read's
lazy draw). Currently dark/harmless, but a latent trap.

### #7 — token-keys trust rests on ingestion-layer signature verification — LOW — CONFIRMED (needs cross-check)
Adoption is fail-closed and gated on `event.pubkey===organizerHex` + `isPlausibleIssuerKey` +
anti-rollback. A valid-but-wrong key can only DoS (draws fail-clean / relay rejects), never
forge tokens (the relay verifies against ITS configured key). BUT if a malicious relay could
inject an event bearing the organizer pubkey with an **invalid signature** and the client does
not `verifyEvent` at ingestion, it could push a bogus `stiq:token-keys` doc and brick draws
fleet-wide. `drawExchange` verifies the 9025 response (`:394`) but the org-config ingestion
path should be confirmed by the key-distribution lens.

### #8 — session anti-rollback watermark can pin token-keys for a session — LOW — THEORETICAL
`_orgConfigAt` is per `(pubkey|d)` and session-only (`AppRuntime.ts:8800`). It advances only
after a real patch parses (8811, correct), but once a legit high-`created_at` token-keys doc
applies, any later **lower**-`created_at` correction is dropped until app restart. Narrow.

### #9 — PoW latency in front of a user-visible send — LOW — THEORETICAL
Each draw request mines to `caps.enrollPow` (`AppRuntime.ts:2359`) and the organizer's 9025
mines to `enrollPoW` too (`mailbox.mjs:381`) — one request + one response PoW per batch (not
per token), so cheap. But the on-demand (post-exhaustion) draw path runs its mining in front
of a user's send; a high operator-set difficulty adds device-side latency there. Bounded by
the async chunked miner.

---

## 3. Better practices / smoother-system recommendations

**P1 (highest leverage) — Partition the organizer's per-epoch budget (and request cap) BY
PURPOSE, or make the coupling explicit.** Fixes #1 and #2, the two most likely real bricks.
Concrete: key draw state by `(credId, epoch, purpose)` — e.g. `perCred[`${ep}:${purpose}`]`
or a nested `{used, seen}` per purpose in `drawTokensForMember` (`organizer-server.mjs:1579`).
This matches the design the wallets already assume (`mediaWallets.ts`: organizers "price/allow
them separately"). If a unified budget is *intentional*, then instead advertise the remaining
budget in caps so the client stops drawing lower-priority domains before it starves space/DM
writes, and map a space `cap:0` to a clearer message than "organizer allowance spent."

**P2 — Close the `post` mis-blind window (#3).** (a) Enforce the documented prerequisite
(distribute purpose keys before flipping `TOKEN_DOMAIN_SEP`, `organizer-server.mjs:1377`) and
republish `stiq:token-keys` on an interval / SIGHUP, not just at boot, so convergence isn't a
one-shot. (b) In `runTokenDraw`, when a `post` draw's `finalize()` fails AND the community
carries any domain-sep key (`hasDomainSepKeys` true), surface the same diagnosable
"community mis-provisioned — refresh keys" as the write-gate (and trigger a token-keys
re-fetch) instead of the opaque "could not unblind tokens" (`drawExchange.ts:418`).

**P3 — Add write-gate unit coverage (#4).** Mirror the C5 read-gate test
(`drawExchange.test.ts:547`): `purpose:'space-write'` + `hasDomainSepKeys()` true +
`spaceWriteIssuerPublicKey` absent → `{ok:false, 'community mis-provisioned — update your
invite'}`, blinds nothing, opens no socket.

**P4 — Resume an unresolved draw across calls (#5).** Persist the in-flight `DrawSession`
(blinded + reqSk + replyPubkey) so a later refill can re-subscribe for the SAME reqHash's
stored 9025 rather than mint a fresh batch that re-charges quota. Cheaper interim: raise the
proactive draw's `attempts`/`timeoutMs` so give-ups are rarer.

**P5 — Wire or quarantine the media-read draw path (#6)** so a future consumer can't spend
from an unstocked wallet.

---

## 4. Cross-cutting notes for the synthesizer

- **KEY-DISTRIBUTION lens**: `stiq:token-keys` (kind-30078) is the ONLY live convergence rail
  for all 7 purpose keys, published only under `TOKEN_DOMAIN_SEP`, gated on organizer pubkey
  + `isPlausibleIssuerKey` + session anti-rollback. It fixes the swk brick AND implicitly the
  `pk` brick (#3). **Please verify the event-ingestion layer runs `verifyEvent` on kind-30078
  before `handleIncomingEvent` (#7)** — the whole trust chain rests on it.
- **SPEND lens**: draw batches are FIXED counts; weight-pricing only changes how many tokens a
  *spend* consumes (`tokenCost.ts:70`), so a heavy weight-priced community drains wallets
  faster → more refills → hits the shared request cap (#2) sooner. The draw side has no
  awareness of per-event cost.
- **WALLET lens**: `reconcileKey` (`wallet.ts:364`) self-heals across a key rotation by
  discarding a stale batch — but it CANNOT rescue #3: there the draw dies at `finalize()`
  before any token is stored, so the wallet simply stays empty. Also note the on-demand top-up
  deposits through a *sibling* wallet instance (`spendMany` resync, `wallet.ts:282`).
- **CRYPTO lens**: `reqHash` is purpose-agnostic (`organizer-server.mjs:1559`), so purpose is
  NOT part of the idempotency identity. This is safe today because RSA moduli differ per
  purpose key — a batch blinded under K_post cannot be unblinded from a K_spacewrite signature
  (`token_domain_sep_test.mjs` pins non-interchangeability) — but it is fragile if signing ever
  became non-deterministic or a purpose-swap semantic were added.
- **UX lens**: three distinct "out of tokens" strings reach users (`BlindTokensExhausted` "no
  posting tokens left"; "out of space tokens (organizer allowance spent)"; "no read tokens
  available"). Under #1/#2 these fire even when the member has ample budget in a DIFFERENT
  domain — actively misleading.
- **SPEC-DRIFT lens**: the client's whole design assumes per-domain **independent** budgets
  (separate wallets, separate batches, media "priced separately"); the organizer enforces ONE
  unified `(credId, epoch)` token budget + ONE request cap. That is a genuine cross-layer
  contract mismatch (#1, #2), not just a tuning choice.
