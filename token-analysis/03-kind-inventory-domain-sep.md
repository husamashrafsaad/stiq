# Lens 03 — Complete token-kind inventory + end-to-end domain-separation map

Branch `worktree-token-pathway-analysis` @ `fdff7ec` (== master). Scope: the authoritative
catalogue of every blind-token domain in STIQ, and whether the three-legged domain-separation
chain (client blind → issuer sign → verify) actually matches for each one.

Read in full: every `client/src/blind/*.ts` (+ its `.test.ts`), `client/src/nostr/capabilities.ts`,
`client/src/contracts/index.ts` (+`.test.ts`), `client/src/onboarding/community.ts`,
`client/src/onboarding/tokenKeys.ts`, `client/src/app/AppRuntime.ts` (draw/wallet/unlock sections),
`relay/internal/relayapp/capabilities.go`, `relay/internal/relayapp/relay.go`,
`relay/internal/policy/membership.go`, `weight.go`, `blinddomain_test.go`, `blindtoken_test.go`,
`spacetokens_test.go`, `relay/internal/config/config.go`, `issuer/organizer-server.mjs` (token-domain
sections), `issuer/contentEpochKeys.mjs`, `issuer/token_domain_sep_test.mjs`, and the three specs
(`TOKENS_EVERYWHERE_SPEC.md`, `MEDIA_TOKENS_CENSORABLE_READS_SPEC.md`,
`TOKEN_SYSTEM_HARDENING_HANDOFF.md`).

---

## 0. Correction to the assumed "5 token kinds"

The brief's 5-kind list conflates two different axes. Restated accurately:

- **"Feed blind-post"** and **"read/censorable-read"** are not two kinds — `post` and `read` are
  the write/read halves of the SAME domain pair, already unified under sibling wallets
  (`EpochWallet` / `ReadWallet`, `client/src/blind/wallet.ts:74-78`, `readWallet.ts:30-34`).
- **"Media tokens"** is not one kind, it is **four**: `picture-write`, `picture-read`,
  `audio-write`, `audio-read` — each with its own issuer keypair, wallet, and join-code field
  (`client/src/blind/mediaWallets.ts:32,47-68`).
- **"Weight-priced tokens"** is not a kind at all. It is a cost multiplier
  (`ceil(chargeableWeight/bytesPerToken)`, floored at 1) applied uniformly to the token **count**
  a `post`, `space-write`, or media-write event must carry (`client/src/blind/tokenCost.ts:70-80`,
  `relay/internal/policy/weight.go:90-99`). It cross-cuts every write domain; it is not itself a
  purpose/issuer-key domain.

The accurate inventory is **8 blind-RSA purpose domains** sharing one mechanism (RFC 9474
RSA-blind-signature, `RSABSSA.SHA384.PSS.Deterministic`): `enroll` (the trust root — not in
`signKeyByPurpose`, not wallet-pooled, presented rather than spent-FIFO) plus 7 spendable-token
purposes: `post`, `read`, `picture-write`, `picture-read`, `audio-write`, `audio-read`,
`space-write`. `client/src/blind/drawExchange.ts:65` (`DrawPurpose` union) and
`issuer/organizer-server.mjs:1563-1571` (`signKeyByPurpose`) are the two canonical enumerations —
note they do NOT literally share a file (see §3.1).

---

## 1. The inventory table

| Domain | Purpose string(s) | Issuer key name (client / organizer / relay) | Join-code field | Client blind/spend fn | Wallet | Verify site (file:line) | Gating flag | Prod state |
|---|---|---|---|---|---|---|---|---|
| **Enroll** (membership credential) | *(not in `signKeyByPurpose`; the fallback default)* | `issuerPublicKey` / `issuerVerifyKey` (base issuer key) / `IssuerPublicKeys` (+ optional `BindingIssuerPublicKeys`) | `ik` (base community code) | enrollment flow (`onboarding/`, outside `blind/*` scope) — draws via `blindTokenSource.ts:31-47 makeMint` | none — single persistent `Credential{token,sig}`, not FIFO-pooled | Relay bind: `membership.go handleBinding:970-1000` (`bindingKeys():315-320`). Organizer per-draw auth check: `organizer-server.mjs verifyCredential:1347-1354` (always against the single base key — see §4.1) | none — always required | always ON |
| **Post** (feed blind-post) | `post` | `postIssuerPublicKey` / `postKey` / `PostingIssuerPublicKeys` | `pk` | `blindTokenSource.ts:31-47` (mint) → `blindSigner.ts:81-148 BlindSigner.sign` → `blindPost.ts:80-112 assembleBlindEvent` (token 0 signs, N-1 `stiq_spend`) | `EpochWallet` / `POST_WALLET_ITEMS` (`wallet.ts:74-78`) | `membership.go handleBlindPost:612-707` via `postingKeys():332-337` (no `stiq_dom` ⇒ default route) | `blindRequired` (bound-npub bypass), `holderProofRequired` (P3 gate), `bytesPerToken` (cost) | Blind path always active once a community key is loaded (no allow-list gate); `blindRequired`/`holderProofRequired` live values not confirmed in this static analysis |
| **Read** (content-encryption meter) | `read` | `readIssuerPublicKey` / `readKey` / *(no relay config field — see §2)* | `rk` | draw via `drawExchange.ts`, spend via `readUnlock.ts:204-240 runReadUnlock` (kind 9026/9027) | `ReadWallet` / `READ_WALLET_ITEMS` (`readWallet.ts:30-34,49-53`) | **Organizer**, not relay: `organizer-server.mjs verifyReadToken:1453-1457` invoked from `issuer/contentEpochKeys.mjs unlockEpoch:137-167` | `content_encryption` (master gate) + `read_auth_required` (reader-auth) | OFF (per user's memory, 2026-07-19) |
| **Picture-write** | `picture-write` | `picWriteIssuerPublicKey` / `picWriteKey` / `PictureWriteIssuerPublicKeys` | `pwk` | `BlindSigner.sign` media route (`blindSigner.ts:118-135`, `MediaTokenRouter`) → tags `['stiq_dom','picture']` | `EpochWallet` from `mediaWallets.ts:77-86 makeMediaWallets`, `MEDIA_WALLET_ITEMS['picture-write']:48-52` | `membership.go postingKeysForDomain('picture'):379-391`, called from `handleBlindPost:663` | `mediaWriteDomains.picture` ⇐ relay's `media_write_domains` (gated on `MediaTokensEnabled && len(PictureWriteIssuerPublicKeys)>0`, `capabilities.go:121-129`) | OFF (`media_tokens_enabled` OFF per memory) |
| **Picture-read** | `picture-read` | `picReadIssuerPublicKey` / `picReadKey` / *(no relay field)* | `prk` | drawable (`drawExchange.ts` purpose routing) | `mediaWallets.ts` `MEDIA_WALLET_ITEMS['picture-read']:53-57` | **NONE** — no consumption path exists anywhere (see Missing Coverage #1) | n/a — never reached | structurally inert, not merely flag-off |
| **Audio-write** | `audio-write` | `audWriteIssuerPublicKey` / `audWriteKey` / `AudioWriteIssuerPublicKeys` | `awk` | mirrors picture-write, `TAG_DOM='audio'` | `MEDIA_WALLET_ITEMS['audio-write']:58-62` | `postingKeysForDomain('audio')` (same site) | `mediaWriteDomains.audio` | OFF |
| **Audio-read** | `audio-read` | `audReadIssuerPublicKey` / `audReadKey` / *(no relay field)* | `ark` | drawable only | `MEDIA_WALLET_ITEMS['audio-read']:63-67` | **NONE** (same gap as picture-read) | n/a | structurally inert |
| **Space-write** (channels/groups/DMs) | `space-write` | `spaceWriteIssuerPublicKey` / `spaceWriteKey` / `SpaceWriteIssuerPublicKeys` | `swk` | `spaceProofs.ts:35-44 buildSpaceTokenTags` (all-proofs chain, every token including index 0 gets a `stiq_spend` proof) | `SpaceWallet` / `SPACE_WALLET_ITEMS` (`spaceWallet.ts:30-34,50-54`) | `membership.go gateSpaceTokens:875-934` + `checkAllSpendProofs:944-968` | `spaceTokensRequired`, gated on `len(SpaceWriteIssuerPublicKeys)>0` both to advertise (`capabilities.go:80`) and enforce (`spaceTokensEnforced():846-852`) | **ON** (per user's memory, 2026-07-19 — relay+organizer redeployed) |
| *(cross-cutting)* Weight-pricing | n/a — applies to `post`/`space-write`/media-write token **count** | n/a | n/a | `tokenCost.ts:70-80` (`utf8ByteLength`, `chargeableWeight`) | n/a | `weight.go TokenCost:90-99`, called from both `handleBlindPost:630` and `gateSpaceTokens:892` | `bytesPerToken` (0 = off) | OFF (0), per specs — no memory note of activation |

Nostr **event kinds** each write domain actually attaches to (the orthogonal axis the brief's
"kind" language partly means): `post`-family tokens ride the blind-content kinds
`{1,7,1111,1018,1068,1222,1244,30023,30351}` (`membership.go blindContentKinds:162-181`);
`space-write` tokens ride the bound-npub space kinds `{42,1311,9,11,12}` + h-tagged kind-7 + DM
gift wrap `1059` (`spaceContentKinds:206-212`, `isSpaceContentKind:217-226`). The two sets are
disjoint by construction so routing is unambiguous (`RejectEvent:475-550`).

---

## 2. Per-domain domain-separation chains

Format: **(a) client blind → (b) issuer sign → (c) verify**, then MATCH/MISMATCH/MISSING.

**`enroll`** — (a) N/A, the credential is drawn once at enrollment, not per-purpose-blinded here.
(b) organizer's single base keypair (`issuerPubKeyB64`/`privateKey`). (c) relay `handleBinding`
against `bindingKeys()` (falls back to general `issuers` when `BindingIssuerPublicKeys` empty).
**MISSING LEG:** the relay's dedicated-binding-key enforcement (`SetBindingIssuers`,
tested in `TestMembershipBindingRequiresBindingIssuer`) has **no organizer-side counterpart** — I
grepped `organizer-server.mjs` for any binding-specific key mint (`bindingKey`, `binding_token_key`,
`BindingIssuer`) and found zero matches. Every other domain (`post`/`read`/media ×4/`space-write`)
gets a `loadOrMintPurposeKey(...)` call (`organizer-server.mjs:1440-1449`); binding does not. So
`config.BindingIssuerPublicKeys` is a fully-built, tested relay feature with no way for a real
deployment to populate it with an actually-distinct key — it can only ever run empty (= today's
single-key fallback), i.e., finding #16's "binding" half ships permanently dark by omission, not by
flag.

**`post`** — (a) `issuerKeyForPurpose(community,'post')` = `postIssuerPublicKey ?? issuerPublicKey`
(`drawExchange.ts:80-97`). (b) `signKeyByPurpose['post'] = postKey.priv`
(`organizer-server.mjs:1564,1572`). (c) `postingKeys()` = `PostingIssuerPublicKeys ?? issuers`
(`membership.go:332-337`). **MATCH** — all three resolve to the same key, propagated via join-code
`pk` + the live `stiq:token-keys` doc + `deploy/stiq-up.sh` writing the organizer's
`/api/token-keys.postPubKey` into the relay's `posting_issuer_public_keys`. One structural risk:
relay-side, `PostingIssuerPublicKeys` is **construction-only** — `Reloader.Apply` (SIGHUP hot-reload,
`relay.go:55-92`) never re-parses it, only `SpaceWriteIssuerPublicKeys` gets that treatment
(`relay.go:80-86`). See §3.2 — this is the general form of the swk bug, latent for every domain
except the one it was already fixed for.

**`read`** — (a) `readIssuerPublicKey ?? issuerPublicKey` (`drawExchange.ts:83,96`). (b)
`signKeyByPurpose['read'] = readKey.priv` (`organizer-server.mjs:1565`). (c) **organizer**
`verifyReadToken` against `readKey.pub` (`organizer-server.mjs:1453-1457`) — confirmed **by
design** there is no relay leg: `config.go:108-109` states outright "Read domains never touch relay
admission (reads are metered at the organizer), so there is no picture/audio READ key here" (the
comment is under the media keys but the architecture applies identically to plain `read`). **MATCH**
for the mint↔redeem pair itself, but see §4.3 for a dead C5 client-side check tied to this domain.

**`picture-write` / `audio-write`** — (a) `picWriteIssuerPublicKey`/`audWriteIssuerPublicKey ??
issuerPublicKey` (`drawExchange.ts:84,86`). (b) `signKeyByPurpose['picture-write'/'audio-write']`
(`organizer-server.mjs:1566,1568`). (c) `postingKeysForDomain(blindDomain(event))` routes a post
tagged `stiq_dom=picture/audio` to `pictureWriteIssuers`/`audioWriteIssuers`
(`membership.go:379-405`, verified in `blinddomain_test.go`). **MATCH** functionally, but same
construction-only SIGHUP gap as `post` (§3.2) — worse here because the *advertisement*
(`media_write_domains`) genuinely IS live-toggleable via `MediaTokensEnabled` (documented as
"SIGHUP-reloadable... this bool can" in `config.go:112-120`), while the *enforcement* key set is
not, so this pairing is the most concretely exploitable instance of the divergence: an operator
who adds picture-write keys and flips `media_tokens_enabled` via SIGHUP (no restart) gets a relay
that *advertises* domain verification it cannot yet *perform*.

**`picture-read` / `audio-read`** — (a) draw-side keys fully resolved
(`picReadIssuerPublicKey`/`audReadIssuerPublicKey`, `drawExchange.ts:85,87`); tokens CAN be minted.
(b) `signKeyByPurpose` entries exist and sign correctly (`organizer-server.mjs:1567,1569`). (c)
**MISSING — no verify/redeem leg exists at all.** `contentCustody.unlockEpoch`
(`issuer/contentEpochKeys.mjs:137-167`) is the only redemption path for ANY read-family token, and
it is permanently bound at construction to `verifyReadToken` (against `readKey.pub` only,
`organizer-server.mjs:1469`) with no `purpose`/domain parameter in its payload shape
(`UnlockRequestPayload`, `client/src/blind/readUnlock.ts:66-71`, has `token/sig/epoch/replyPubkey`
only). Client-side, `AppRuntime.unlockContentEpoch` (`AppRuntime.ts:2672-2767`) is the only caller
of `runReadUnlock`, and it exclusively spends `this.readWallet` (the plain content-read pool) —
never `mediaWallets.get('picture-read'|'audio-read')`. This is a genuine 2-of-3-legs-only domain:
mint works, redeem does not exist. **This is documented as a deliberate, known deferral** ("media-READ
wallets staying plumbed-dark", `MEDIA_TOKENS_CENSORABLE_READS_SPEC.md` §"Deferred"; "Per-media
content-epoch keys... deferred with the media-READ wallets staying plumbed-dark",
`TOKENS_EVERYWHERE_SPEC.md` §7) — not a silent regression — but it is exactly the shape of gap the
brief asks this lens to flag: a kind with a mint path and no wire/verify path.

**`space-write`** — (a) `spaceWriteIssuerPublicKey ?? issuerPublicKey` (`drawExchange.ts:90`). (b)
`signKeyByPurpose['space-write'] = spaceWriteKey.priv` (`organizer-server.mjs:1570`). (c)
`m.spaceWriteIssuers` — **explicitly no fallback** to `postingKeys()`/`issuers`
(`membership.go:254-260` doc, `gateSpaceTokens:889-891` rejects outright when empty). **MATCH**, and
this is the domain the swk bug already burned: the client leg used to go stale for
already-enrolled/short-code members (the field simply read `undefined` off their stored
`EnrolledCommunity`, because it shipped only inside the join code, parsed once at enrollment) while
the organizer/relay legs were already correct — fixed by the live `stiq:token-keys` kind-30078
broadcast (`client/src/onboarding/tokenKeys.ts`, `organizer-server.mjs publishTokenKeys:3054-3068`).
`space-write` is also the ONLY domain whose relay-side issuer-key set is SIGHUP-hot-reloadable
(`relay.go Apply:80-86`, `UpdateSpaceWriteIssuers`) — a fix applied here and nowhere else (§3.2).

---

## 3. Inconsistencies & unification opportunities

Numbered, each with the concrete divergence and a unified alternative.

**1. No single shared domain-vocabulary file — three independent enumerations that must be
kept in lockstep by comment discipline alone.** `client/src/blind/drawExchange.ts:65`
(`DrawPurpose` union), `issuer/organizer-server.mjs:1563-1571` (`signKeyByPurpose` object keys),
and the relay's per-domain `Set*Issuers`/`postingKeysForDomain` dispatch
(`membership.go:339-391`) each hand-declare the same 7 purpose strings in a different language
with no shared source. This is architecturally somewhat unavoidable (TS/JS/Go can't literally
import one file), but the *within-language* instances of the same problem are avoidable and one
already bit production: `KIND_READ_AUTH = 9028` is a named, exported constant on the organizer
side (`organizer-server.mjs:251`) but a **bare inline literal** on the client
(`AppRuntime.ts:2709`, `kind: 9028, // KIND_READ_AUTH — must match the organizer`) — it is
conspicuously **absent from `client/src/contracts/index.ts`**, whose entire stated purpose is "One
TS module so client constants can never drift from the relay/organizer" (`contracts/index.ts:2-9`).
Every other mailbox kind (9011/9020/9023/9024/9025/9026/9027) IS centralized there. Unification:
add `KIND_READ_AUTH = 9028` to `contracts/index.ts` alongside the other mailbox kinds; it is a
one-line, zero-behavior-change fix that closes the one wire constant in the whole token system
that isn't centrally owned client-side.

**2. Purpose-key hot-reload is implemented for exactly one domain (`space-write`) and silently
absent for four others (`binding`, `post`, `picture-write`, `audio-write`).** `relay.go`'s
`Reloader.Apply` (the SIGHUP path) only calls `UpdateSpaceWriteIssuers` — never an equivalent for
`BindingIssuerPublicKeys`/`PostingIssuerPublicKeys`/`PictureWriteIssuerPublicKeys`/
`AudioWriteIssuerPublicKeys` (confirmed: `Membership` exposes only `Set*` — construction-time —
for those four; no `Update*` alias exists on the type at all). Meanwhile every domain's
*advertisement* (`StiqCapabilities`, `capabilities.go`) reads the live, SIGHUP-refreshed `cfg`
directly — `token_domain_sep` (`len(cfg.PostingIssuerPublicKeys)>0`, line 88) and
`media_write_domains` (gated on the live-reloadable `cfg.MediaTokensEnabled`, lines 121-129) both
recompute from the fresh config on every NIP-11 fetch. So for `post`/`picture-write`/`audio-write`,
a SIGHUP-only key addition/rotation produces exactly the advertise-without-enforce divergence that
was diagnosed and fixed for `space-write` specifically (the comment at `relay.go:72-79` names this
failure mode explicitly: "a SIGHUP that flipped `space_tokens_required` ON left the relay
ADVERTISING the requirement... while its ENFORCEMENT had zero issuer keys in memory"). The fix
that was applied to one domain should be generalized: add `Update{Binding,Posting,PictureWrite,
AudioWrite}Issuers` and call them from `Reloader.Apply` exactly like `UpdateSpaceWriteIssuers`.

**3. The client's C5 fingerprint-mismatch check covers 2 of 7 spendable domains.**
`RelayCapabilities.purposeKeyFingerprints` (`client/src/nostr/capabilities.ts:82-86`) parses only
`posting`/`binding`/`read` off the relay's `issuer_key_fingerprints` block — even though the relay
DOES emit a `space_write` entry there (`capabilities.go:97`) and the client silently drops it
(`parseRelayCapabilities:362-369` reads exactly `fpBlock.posting/binding/read`, never
`fpBlock.space_write`). `AppRuntime.verifyCommunityProvisioning` (the C5 hard-block/advisory-warn
check) therefore can only ever catch a stale/wrong `postIssuerPublicKey` or `readIssuerPublicKey`
— never a stale/wrong `spaceWriteIssuerPublicKey` or any of the four media keys, by construction,
regardless of relay schema version. (`space-write`'s specific known failure mode — a *missing*
key, not a *wrong* one — is separately caught by `drawExchange.ts`'s own write-gate at
lines 461-477, a different and narrower check; a *wrong-but-present* `swk` would sail through
today with no advisory at all.) Unification: widen `purposeKeyFingerprints` to carry
`space_write` (data already on the wire) and, ideally, the four media fingerprints (relay would
need to start emitting them — currently it does not, see Missing Coverage #3).

**4. The client's C5 `read` fingerprint gate is checking a field the relay can never populate.**
`drawExchange.ts:161-169`'s `readFingerprint` parameter is sourced from
`caps.purposeKeyFingerprints.read`, but the relay's `issuer_key_fingerprints` map
(`capabilities.go:89-98`) only ever emits `enroll`/`posting`/`binding`/`space_write` keys — there is
no `"read"` entry, consistent with `config.go` carrying no `ReadIssuerPublicKeys` field at all (by
design — reads never touch relay admission). So `caps.purposeKeyFingerprints.read` is always
`undefined` against every relay in this codebase, and the C5 read-gate at
`drawExchange.ts:454-460` can structurally never fire. This isn't a live bug (it fails open to
exactly the pre-C5 behavior), but it is dead code guarding against a signal the current
architecture cannot produce — worth a comment noting that, or removing, so a future reader doesn't
assume it is load-bearing.

**5. Epoch is three unrelated concepts sharing one word.** (i) **Draw-quota epoch** —
`currentEpoch()` (`contracts/index.ts:424-426`), a day-index used purely for the per-credential
per-day mint quota (`draws.json`); the SAME signing key is used forever, no rotation. (ii)
**Content epoch** — `contentEpochKeys.mjs`'s `state.current`, which rotates the *symmetric* K_E
body-encryption key every `rotateEvery` **posts** (volume-based, not time-based) — a completely
different key, different rotation trigger, different custody (`issuer/contentEpochKeys.mjs:104-130`).
(iii) **The deferred per-epoch *signing*-key rotation** (`TOKEN_SYSTEM_HARDENING_HANDOFF.md` §5) —
designed but not built — would introduce a THIRD, time-windowed meaning bound to the RSA issuer
key itself (`stiq_epoch` tag, multi-day window). All three are called "epoch" with no
disambiguating prefix at most call sites (client `wallet.ts`'s `StoredToken.e` is (i);
`blindPost.ts`'s `TAG_KE`/`contentEpochOf` is (ii)). Unification: at minimum, rename in comments/docs
to `drawEpoch` / `contentEpoch` / `keyEpoch` consistently — the current code is careful about it
in prose but the wire tag name `ke` and casual "epoch" usage in shared code (e.g.
`drawExchange.ts`'s own `epoch: number` field, used for (i) despite the file also importing
content-epoch-adjacent purposes) invite a maintenance mix-up.

**6. Error-handling asymmetry between the two "all tokens must verify" chains.** The blind path
(`handleBlindPost`) treats an invalid stiq_spend proof as `codeHolderProofInvalid` gated on
`holderProofRequired` (dark by default — an unset flag makes the WHOLE holder-proof check a no-op,
line `689-696`). The space path (`gateSpaceTokens`/`checkAllSpendProofs`) treats the identical
proof-shape failure as **always-enforced**, no flag (`checkAllSpendProofs:944-968` runs
unconditionally once a token is present). This divergence is well-justified in the comments ("no
dark/bearer mode for this chain: it is born holder-bound") but it means "does a bad `stiq_spend`
proof reject the event" has a DIFFERENT answer depending on which of the two structurally-similar
chains an event took, which is easy to forget when reasoning about either in isolation.

**7. Wallet key-rotation self-heal is implemented once (`EpochWallet.reconcileKey`,
`wallet.ts:364-382`) and correctly inherited by every subclass** (`ReadWallet`, `SpaceWallet`, the
four `mediaWallets.ts` instances) — this is the single best unification example in the whole
system and should be the template for anything above (storage-key naming already follows this
pattern perfectly: `stiq.wallet.*` / `stiq.readwallet.*` / `stiq.spacewallet.*` /
`stiq.{pic,aud}{write,read}wallet.*`, all via one `WalletItemBase`/`walletStorageKeys` helper,
`wallet.ts:67-117`). Worth calling out explicitly as the positive counter-example: this part of the
system did NOT hand-roll seven copies.

---

## 4. Missing coverage

**1. Picture-read and audio-read tokens have no consumption path (repeated from §2 for
visibility as a coverage gap, not just a chain break).** Draw-side: complete (dedicated wallet,
dedicated issuer key, dedicated `DrawPurpose` string, `AppRuntime` binds the fingerprint —
`AppRuntime.ts:3127-3138`). Spend-side: `AppRuntime.stockAuxiliaryWallets`
(`AppRuntime.ts:2408-2439`) — the ONE scheduler that proactively tops up auxiliary wallets — only
ever builds jobs for `space-write`/`picture-write`/`audio-write`; it never drives a `picture-read`
or `audio-read` draw at all, so even the MINT side is never actually exercised by any running code
path today (the wiring exists but nothing calls it). And as established, `runReadUnlock`
(the only redemption primitive) is purpose-blind and hardwired to the generic `readWallet`. Net:
these two domains are currently 100% vestigial — fully-provisioned key material and wallets that
will never hold or spend a token under present code. Documented as deliberate deferral in both
specs; still worth flagging because "documented dark" and "structurally unreachable" are different
levels of dead, and a future implementer wiring up per-media sealing will need a NEW mailbox
payload shape (a domain/purpose field on `UnlockRequestPayload`) rather than just flipping a flag.

**2. The organizer's dedicated-binding-key domain (finding #16's "binding" half) has no
minting implementation** — covered in depth in §2's `enroll` chain and §3 is the structural
consequence; listed again here because it means **one of the four findings the code's own
comments cite by number (#3, #4, #16, #29) is only half-delivered**, and it's the one guarding the
membership/enrollment trust root rather than a downstream content type.

**3. The relay never emits fingerprints for `read`, `picture-write`, `picture-read`,
`audio-write`, or `audio-read`** — `capabilities.go`'s `issuer_key_fingerprints` map
(`:89-98`) has exactly 4 keys (`enroll`, `posting`, `binding`, `space_write`); the other 4 domains
have no relay-side hash exposed for a client to pin against, even in principle. Combined with
finding 3 in §3 (client doesn't parse `space_write` either), the C5 fingerprint-mismatch check
effectively covers only the two oldest domains, `post` and `read` (and even `read`'s coverage is
inert per finding 4 in §3 — the relay never emits a `read` fingerprint at all, only a `posting` and
`binding` one alongside `space_write`).

**4. Client-side double-spend/witness detection (`doubleSpend.ts`, `spendWitness.ts`, kind
1986) is structurally blind-path-only — it cannot recognize a space-write double-spend at all.**
Traced precisely: `computeValidSpentTokenIds` (`doubleSpend.ts:96-133`) assumes the blind-path tag
layout (token 0 has NO proof and `event.pubkey===Q0`; tokens 1..N-1 each have a proof at
`spends[i-1]`). A space-content event has the OPPOSITE shape (`spaceProofs.ts buildSpaceTokenTags`
— every token, including index 0, gets a proof, all N of them, positionally aligned 1:1 with
tokens, not offset by one). Feeding a space event through `computeValidSpentTokenIds`: token 0
fails (`bytesToHex(Q0) !== event.pubkey`, since the signer is the member's real npub, not a token);
tokens 1..N-1 each check `spends[i-1]` — which is actually the proof for token `i-1`, not token
`i` — against the WRONG public key, so schnorr verification fails for all of them. The function
therefore returns `[]` for every space-content event, unconditionally. Consequence: the P4
double-spend witness mechanism (`KIND_SPEND_WITNESS=1986`, `contracts/index.ts:127`) — a
defense-in-depth signal against a misbehaving/malicious relay or mirror that admits the same token
twice — exists ONLY for the blind feed path. The relay's own `SpendAllForEvent` still correctly
PREVENTS a real space-write double-spend server-side (verified live in
`TestSpaceTokenAdmitsAndSpends`, `spacetokens_test.go:140-157`), so this is not a live security
hole against the current single-relay deployment — but if a mirror ever admitted a conflicting
space-write event, no client anywhere could detect or hide it the way it can for feed content.

**5. Per-media content-epoch keys are deferred, so "media read tokens" and "text read tokens"
currently unlock the exact same K_E** — explicitly acknowledged in both specs. Not a bug, but
worth restating precisely for the synthesizer: even once picture-read/audio-read gain a redemption
path, TODAY's sealing model means a member who owns exactly one text `read` token could already
decrypt a media blob sealed alongside it, because `BlindSigner`/media blobs seal under the SAME
single content epoch the feed uses (`TOKENS_EVERYWHERE_SPEC.md` §3.5, §7). Per-media pricing is
therefore not yet meaningful even if the redemption gap above were closed.

**6. `bytes_per_token` is read from a relay config field but the client has no live wiring to
learn it independent of the (already-existing) `caps.enforcedFlags.bytesPerToken` NIP-11 path** —
this is flagged as "deferred polish" directly in `TOKEN_SYSTEM_HARDENING_HANDOFF.md` §5's closing
paragraph; listed here only for completeness since it touches the weight-pricing cross-cutting
row in the inventory table.

---

## 5. Cross-cutting notes for the synthesizer

- **There is no single canonical domain-separation *primitive*, but there is a single canonical
  domain-separation *pattern*, followed with 90% fidelity.** Every real domain (excluding the
  unbuilt `binding`) is: (mint) `newTokenKeypair()` → blind under `issuerKeyForPurpose(...)` →
  (sign) `signKeyByPurpose[purpose]` → (verify) a dedicated `*Issuers` field with fallback-to-general
  semantics. This is copy-implemented per domain rather than table-driven on the relay (seven
  hand-written `Set*`/`postingKeys*` accessors instead of one `map[string][]*rsa.PublicKey`
  keyed by domain string) and on the organizer (seven `let xKey = {...}` variable declarations
  instead of a single `Map`). The copy-paste itself hasn't caused a bug (the swk bug was a
  CLIENT-side propagation gap, not a relay-side copy-paste error), but it IS why the SIGHUP
  hot-reload fix (finding 2, §3) landed on only one of five copies — a table-driven
  `map[purpose]*issuerState` on the relay would have made "reload all of them" a loop instead of
  five call sites to remember.
- **The relay-verification assumption in the task brief ("(c) relay verification") does not hold
  uniformly** — it holds for `post`, media-write ×2, and `space-write` (5 of 7 spendable domains),
  but `read`/`picture-read`/`audio-read` are verified at the **organizer mailbox**, never the
  relay, by deliberate design (the relay stores only opaque sealed bytes and never sees content
  keys). Any downstream analysis that assumes "the relay enforces domain X" must special-case the
  read family.
- **Purpose/domain strings are duplicated, not shared, across all three languages** — this is
  probably not fully fixable (TS/Go/JS can't import one file) but IS mitigated today by
  cross-impl parity tests (`token_domain_sep_test.mjs`, `tokenCost.test.ts` ↔ `weightprice_test.go`,
  `blinddomain_test.go`) that pin the byte-for-byte contracts. The ONE place this discipline
  lapsed within a single language is `KIND_READ_AUTH=9028` (finding 1, §3) — worth flagging to
  whichever lens covers "spec vs. impl backlog" as a trivial, high-value fix.
- **The swk bug's root cause (a value that ships ONLY inside the join code, parsed once at
  enrollment, with no live-update path) was fixed with a general mechanism** — the
  `stiq:token-keys` kind-30078 broadcast (`tokenKeys.ts`) applies to ALL seven purpose keys, not
  just `swk` — so a *repeat* of the exact original bug (client-side staleness) is now
  structurally hard for any of the 7 domains. What remains open is the RELAY-side mirror of the
  same class of bug (advertise vs. enforce divergence via SIGHUP, findings 2 and 3, §3) — same
  bug shape, opposite side of the wire, not yet given the same general fix.
- **Prod-state caveat:** the ON/OFF values in §1's table for `space_tokens_required` /
  `content_encryption` / `read_auth_required` / `media_tokens_enabled` are sourced from the user's
  own standing memory note (2026-07-19, this session's branch point), not from re-querying a live
  relay — this analysis is static-code-only. `blind_required`, `holder_proof_required`, and
  `bytes_per_token`'s live values were NOT independently confirmed anywhere in scope; the table
  marks them accordingly rather than guessing.
