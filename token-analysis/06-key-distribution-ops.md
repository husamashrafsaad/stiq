# Lens 06 — Key distribution, config propagation, hot-reload, activation, rate-limit/DoS

Branch `worktree-token-pathway-analysis` @ `fdff7ec` (== master). Scope: does everyone —
client, organizer, relay — agree on issuer keys and enforcement flags **live**, without a
re-enroll or restart, for **all 5 token kinds** (feed blind-post pk/rk, space-write swk, media
stiq_dom pwk/prk/awk/ark, read/censorable-read, weight-priced)? This report cross-references
two sibling reports that independently converged on part of the same root cause from different
entry points: `01-draw-mint-pathway.md` (draw/mint) and `02-spend-verify-pathway.md`
(spend/verify). Where a finding is corroborated across lenses that is called out explicitly —
it's the strongest confidence signal in this whole analysis.

Primary files read: `client/src/onboarding/tokenKeys.ts`(+test), `join.ts`, `community.ts`,
`communities/communityStore.ts`; `client/src/app/AppRuntime.ts` (applyOrgConfig,
verifyCommunityProvisioning/C5, drawForWallet, onRelayConnected); `client/src/blind/
drawExchange.ts`; `client/src/nostr/capabilities.ts`, `subscriptionPlan.ts`; `issuer/
organizer-server.mjs` (publishTokenKeys, /api/activation, SIGHUP), `organizer-nostr.mjs`
(signConfig/publish), `mailbox.mjs`; `relay/internal/relayapp/{relay,capabilities}.go`(+test),
`relay/internal/config/config.go`, `relay/internal/policy/membership.go`, `relay/internal/
ratelimit/ratelimit.go`(+test), `relay/main.go`, `deploy/stiq-up.sh`.

---

## 1. How it works today

### 1.1 The propagation chain, per purpose key

Seven purpose-specific issuer keys exist: `pk`(post) `rk`(read) `pwk`(picture-write)
`prk`(picture-read) `awk`(audio-write) `ark`(audio-read) `swk`(space-write), plus the
foundational enrollment key `ik`/K_enroll. All seven are minted together, gated on ONE org
env var: `TOKEN_DOMAIN_SEP = STIQ_TOKEN_DOMAIN_SEP===1` (`organizer-server.mjs:1372`); when
off, every purpose key equals K_enroll and there is nothing to distribute
(`organizer-server.mjs:1426-1447`, `loadOrMintPurposeKey` per purpose).

**Chain A — new member (join code):** organizer's join-code builder inlines whichever purpose
keys it currently holds (`organizer-server.mjs:413-418`, gated `TOKEN_DOMAIN_SEP && !SHORT_LINKS`);
client parses them 1:1 into `Community.{postIssuerPublicKey,...,spaceWriteIssuerPublicKey}`,
each independently validated by `isPlausibleIssuerKey` — one malformed key drops only that
field, never the whole code (`join.ts:481-514`). A **short** (key-less) code carries none of
these — every field is simply absent (`community.ts:98-101` sentinel doc). Either way
`toEnrolledCommunity`/`CommunityStore.upsert` preserve absence-vs-presence exactly
(`communityStore.ts:417-449`, `520-598` absent-stays-absent guards) — a later upsert can never
silently erase a key the member already resolved.

**Chain B — live convergence (existing OR key-less member):** organizer broadcasts kind-30078
`d=stiq:token-keys` with **all seven** keys together, at boot (`organizer-server.mjs:3043`)
and again after every `/api/activation` POST (`:2609`) — `publishTokenKeys` (`:3054-3068`)
is all-or-nothing per call (one doc, one publish), never per-domain. Client's org-config
subscription (`subscriptionPlan.ts:868-872`, `{kinds:[30078], authors:[organizerPubkey],
limit:30}`, **no `since`**) re-fetches this doc — along with every other addressable org-config
doc — on **every relay (re)connect**, so a brand-new member and a 6-month member converge
through the identical rail; there is no special-cased "first sync." `handleIncomingEvent`
routes it to `applyOrgConfig(TOKEN_KEYS_D_TAG, ...)` (`AppRuntime.ts:8684-8694`) →
`parseTokenKeysEvent` (`tokenKeys.ts:61-79`) validates each of the 7 wire keys with the SAME
`isPlausibleIssuerKey` bound as the join code and **fails the whole doc closed** on one bad key
(`tokenKeys.ts:74`) — then `communities.upsert()` persists the patch (`AppRuntime.ts:8812-8822`)
and `EpochWallet.setKeyFingerprint` discards any now-stale wallet contents
(`AppRuntime.ts:3110-3142`, `wallet.ts:176-186`). **This half of the pipeline treats all 7
purposes uniformly — there is no kind left on an enrollment-only path at the client/organizer
layer.** This directly answers the "coverage" question for the client+organizer side: yes,
generalized correctly.

**Chain C — relay admission (where it stops being uniform):** the relay's `Membership` struct
holds a *separate* Go field per domain — `issuers`(enroll) `bindingIssuers` `postingIssuers`
`pictureWriteIssuers` `audioWriteIssuers` `spaceWriteIssuers` (`membership.go:238-260`). Every
one of the first five is commented **"Set once at construction; never mutated, so it needs no
lock"** (`:239-253`) and has no `Update*` method at all. Only `spaceWriteIssuers` is
mutex-guarded and has `UpdateSpaceWriteIssuers` (`:349-359`). `Reloader.Apply` — the function
every SIGHUP calls (`main.go:93-99`, itself triggered by the dashboard's
`/api/activation`→`reloadRelay()`, `organizer-server.mjs:181-188`) — re-parses and swaps **only**
`SpaceWriteIssuerPublicKeys` (`relay.go:72-86`); posting/picture/audio/binding key **sets** are
never touched after `New()` (`relay.go:259-294` region). Meanwhile `Reloader.Config()` — the
same live config `StiqCapabilities` reads for NIP-11 — reflects the **fresh** file on every
SIGHUP regardless (`relay.go:87-91`), so the **advertised** `issuer_key_fingerprints.posting`
and `media_write_domains` update immediately while the **enforced** key set for those same
domains does not. This is the *identical* advertise-vs-enforce split that caused the original
swk incident, generalized to every domain except the one it was fixed for.
→ **Independently found and documented in detail as F1 in `02-spend-verify-pathway.md`
(relay.go:55-92, membership.go field docs) — I re-verified it from first principles here and
concur completely; see §2.1 below for the angle that report doesn't cover.**

**Chain D — read-family keys never touch relay admission at all.** There is no
`ReadIssuerPublicKeys` config field anywhere in `relay/internal/config/config.go` — read/media-read
tokens are verified **only** by the organizer's kind-9026/9027 unlock mailbox
(`organizer-server.mjs:1526-1547`, `READ_PURPOSES`), never presented to the relay as an admission
event. So "relay hot-reload" is not merely absent for `rk`/`prk`/`ark`, it's **architecturally
inapplicable** — a different, and by itself correct, model (config.go:104-109 says this
explicitly). The organizer's own `readKey`/`picReadKey`/`audReadKey` are fixed at organizer-process
boot like every other purpose key, with no live-rotation path — an operational note, not a bug
class (read-domain rotation is no likelier to be needed than posting-domain rotation, and
neither has any live-rotation tooling anywhere in this codebase).

**Chain E — weight-pricing is not a key domain at all.** `bytes_per_token` has no issuer key —
it's a plain `int` on `Membership` (`membership.go:268-270`), reloaded via `UpdateBytesPerToken`
in `Apply` exactly like `blindRequired`/`holderProofRequired` (`relay.go:65-68`), and the client
reads it straight off live `enforcedFlags.bytesPerToken` every reconnect
(`capabilities.ts:333`, `AppRuntime.ts:3284`). **Fully hot-reload-safe today — there is no
key-distribution risk for this "kind."** Worth stating explicitly since the shared-context framing
groups it with the other four as if it had a key-sync story; it doesn't.

### 1.2 Live-sync-vs-start-only coverage matrix

| Purpose (wire key) | Client join-code + `stiq:token-keys` adoption | Organizer broadcasts (publishTokenKeys) | Organizer signs live (per-process) | Relay **enforces** against | Relay hot-reloads the enforcing key on SIGHUP | Relay **advertises** (NIP-11) | Client proactive drift check (C5) | Client reactive draw-time gate |
|---|---|---|---|---|---|---|---|---|
| enroll (`ik`/K_enroll) | n/a (foundation, resolved via `cid`+NIP-11 `issuer_keys.enroll`, `join.ts:395-412`) | n/a | fixed at boot | `bindingIssuers ‖ issuers` (kind-9011) | **NO** — construction-only | `issuer_key_fingerprints.enroll`, `issuer_keys.enroll` (both live) | n/a | n/a |
| post (`pk`) | **YES**, uniform | **YES** | fixed at boot | `postingIssuers ‖ issuers` | **NO** — construction-only | `issuer_key_fingerprints.posting` (live) | code exists but **DORMANT** — schema-gated, advisory-only at today's `schemaVersion=1 < CAPS_SCHEMA_PURPOSE_FINGERPRINTS=2` (`AppRuntime.ts:3196,3220`; see lens 01 finding #3) | **NO** — write-gate explicitly excludes `'post'` (`drawExchange.ts:471`) |
| read (`rk`) | **YES**, uniform | **YES** | fixed at boot | **never** (organizer-only, 9026/9027) | n/a | **field doesn't exist** in `issuer_key_fingerprints`; `issuer_keys.read` hardcoded `""` (`capabilities.go:105-109`; see lens 08 finding #7) | code exists but **can never fire** — `fps.read` parses to `undefined` against any real relay | **YES**, but only wired for the generic content-read call site (`AppRuntime.ts:2732`); gate itself needs `readFingerprint` supplied, which is always undefined in practice |
| picture-write (`pwk`) | **YES**, uniform | **YES** | fixed at boot | `pictureWriteIssuers ‖ postingIssuers ‖ issuers` | **NO** — construction-only | aggregated only into boolean `media_write_domains` (no per-domain fingerprint) | **NO** — no field, no comparison, in either `capabilities.ts` or `verifyCommunityProvisioning` | **YES** — write-gate (`hasDomainSepKeys`, uniform across write purposes) |
| audio-write (`awk`) | **YES**, uniform | **YES** | fixed at boot | `audioWriteIssuers ‖ postingIssuers ‖ issuers` | **NO** — construction-only | same as picture-write | **NO** | **YES** — write-gate |
| picture-read (`prk`) | **YES**, uniform | **YES** | fixed at boot | never (organizer-only; no relay field exists) | n/a | not advertised at all | **NO** | **NO** — read-family purposes are excluded from the write-gate, and no fingerprint exists to wire a read-gate to; also no draw call-site is wired yet (media-read spend is unbuilt — see lens 08 #6) |
| audio-read (`ark`) | **YES**, uniform | **YES** | fixed at boot | never | n/a | not advertised | **NO** | **NO** — same as picture-read |
| space-write (`swk`) | **YES**, uniform | **YES** | fixed at boot | `spaceWriteIssuers` (dedicated, no fallback) | **YES** — the only domain with `Update*`+mutex (`relay.go:80-86`, `membership.go:349-359`) | `issuer_key_fingerprints.space_write` **exists and is live** (`capabilities.go:97`) | **NO** — `RelayCapabilities.purposeKeyFingerprints` (`capabilities.ts:82-86`) has no `spaceWrite` field; `parseRelayCapabilities` never reads `fpBlock.space_write` (`:364-368`); `verifyCommunityProvisioning` (`AppRuntime.ts:3194-3232`) never compares it. **The relay ships the exact signal C5 needs and the client silently drops it on the floor.** | **YES** — write-gate |
| weight-pricing (`bytes_per_token`) | n/a — not a key | n/a | n/a | `Membership.bytesPerToken` (mutex int) | **YES** (`UpdateBytesPerToken`) | `enforced.bytes_per_token` (live) | n/a | n/a |

Reading the matrix: **the client+organizer half of the pipeline (columns 2-4) is fully,
correctly generalized across all 7 purposes** — this is the swk fix done right, and it covers
every kind including new ones added since. **The relay+detection half (columns 5-8) is where
the swk fix was narrow**: only one enforcement path was hot-reload-fixed, and only one detection
path (C5, and only for `pk`) was ever built, and even that one is currently dormant by design.
Every other kind depends **entirely** on the reactive draw-time gate (col. 9) — which is itself
solid and uniform for WRITE purposes, absent for READ purposes, and only self-heals once the
(possibly never-repaired) `stiq:token-keys` doc lands.

### 1.3 Activation atomicity, precisely

`POST /api/activation` (`organizer-server.mjs:2577-2614`) does, **in this order**:
1. Guardrail checks **against the config FILE** (`readRelayConfig()`, `:2584-2594`) — not
   against the relay **process's** actual loaded key state. `has('picture_write_issuer_public_keys')`
   can be true from a stale write the relay was never restarted to pick up.
2. `writeRelayConfig(cfg)` — synchronous (`:2603`).
3. `await reloadRelay()` — sends `pkill -HUP` and resolves once the signal is *sent*
   (`:2604`, `organizer-server.mjs:181-188`); it does not wait for the relay's SIGHUP goroutine
   to finish `config.Load`+`reloader.Apply` (a few ms in practice — not itself a real risk).
4. `publishTokenKeys().catch(...)` — **fire-and-forget, not awaited** (`:2609`).
5. Returns `{ok:true, reloaded, state}` to the dashboard **before step 4 can possibly finish.**

So: relay **flag** and (for space-write only) relay **key** update together, atomically enough,
within ~1 SIGHUP round-trip. Relay flag and relay key do **not** update atomically for
post/picture/audio (per §1.1 Chain C — the key doesn't update at all on this path). Client
**capability** adoption is fully decoupled from all of the above: it happens on the client's
**next relay (re)connect** (`AppRuntime.ts:3278-3291`, `_relayCaps` is refreshed "ONCE per relay
(re)connect," no timer, no push). A client with a long-lived Tor/WS session that stays open
through the whole flip will not see the new `enforcedFlags`/`mediaWriteDomains` until it
happens to reconnect — during that window it may attempt a now-required-token write without
attaching one and get rejected (`[space_token_required]`-class, retryable) or vice-versa. **This
self-heals automatically on the next reconnect; the failure mode during the window is a normal,
visible, retryable rejection — not silent loss or a stuck wallet.** Separately, and with no
automatic bound at all: client **key** adoption (the `stiq:token-keys` re-broadcast) depends on
step 4 actually landing on the relay — see §2.2.

---

## 2. Gaps, bugs, and risks

Ordered by severity. Each states CONFIRMED (verified directly by reading the code paths in this
repo) or THEORETICAL (plausible from the code but not exercised/reproduced).

**1 — Relay enforcement hot-reload is asymmetric: only space-write. [HIGH, CONFIRMED — same
root cause independently found as F1 in `02-spend-verify-pathway.md`; re-verified here from
`relay.go:55-92` + `membership.go:235-373` directly]**
Failure scenario: an operator adds `picture_write_issuer_public_keys`/`audio_write_issuer_public_keys`
to the relay's `config.json` (or rotates an existing `posting_issuer_public_keys` entry) without a
full `systemctl restart stiq-relay`, then flips `media_tokens_enabled` (or nothing at all, for a
pure rotation) via the dashboard, which only SIGHUPs. `StiqCapabilities` advertises the new
domain/fingerprint immediately (reads live `Reloader.Config()`); `Membership.pictureWriteIssuers`
(etc.) stays whatever it was at the last real process start. Updated clients start attaching
`stiq_dom`-tagged tokens blinded under the new key; `postingKeysForDomain` falls back to the
**stale** posting/general keys (`membership.go:379-390`); every media/rotated-posting write is
rejected. **Mitigating factor found in `deploy/stiq-up.sh`**: its own key-provisioning steps
(`:1536-1564` posting/picture/audio/space together, `:1634-1637` content-encryption,
`:1657-1670` space-tokens) all pair a config write with `systemctl restart stiq-relay.service`,
never SIGHUP-only — so an operator who **only ever uses stiq-up.sh to touch keys** never hits
this. The exposure is specifically the dashboard's own `/api/activation` path (no SSH, the
persona this whole system is built for — comments literally call out "an organizer with no SSH
habit") combined with any future/manual key change that isn't routed back through stiq-up.sh's
restart. Given this is the *exact* bug class that already shipped once for swk, and 4 of 5
enforcement key sets are still exposed to it, this is the single highest-leverage relay-side fix
remaining (see §3.1 — I concur with lens 02's recommendation).

**2 — The client's proactive drift detector (C5) has no plumbing for space-write or media at
all — a deeper gap than the dormant-but-armable posting check. [HIGH, CONFIRMED — novel]**
`RelayCapabilities.purposeKeyFingerprints` (`capabilities.ts:82-86`) is typed
`{posting?, binding?, read?}` — there is no `spaceWrite` field, even though the relay **does**
advertise `issuer_key_fingerprints.space_write` live (`capabilities.go:97`, confirmed present in
the wire shape by direct read; also asserted in `capabilities_test.go`'s
`SpaceWriteIssuerPublicKeys` cases). `parseRelayCapabilities` (`capabilities.ts:358-369`) reads
only `fpBlock.posting`/`.binding`/`.read` — the `space_write` key the relay puts on the wire is
parsed into nothing and dropped. `verifyCommunityProvisioning`/C5 (`AppRuntime.ts:3194-3232`)
correspondingly never compares a space-write (or picture-write/audio-write) fingerprint against
the community record. Contrast with `pk`: lens 01 finding #3 shows the **posting** check exists
in code but is *dormant* (schema-gated at `CAPS_SCHEMA_PURPOSE_FINGERPRINTS=2`, today's relay
advertises `1`) — that one is one relay schema-version bump away from arming, with **zero new
client code**. Space-write/media have no equivalent code to arm at all; closing this gap needs
a new field on the type, a new parse branch, and a new comparison branch — a strictly bigger
lift than posting's. **Concrete failure scenario distinct from the original incident**: this
time the key isn't *missing* (which the reactive draw-time gate already catches, see finding #4
in `01-draw-mint-pathway.md`) but *stale* — e.g. a member's `stiq:token-keys` re-broadcast never
landed (see finding #3 below) after a `swk` **rotation**, so the community record still holds
the *old* key, `hasDomainSepKeys`/`purposeIssuerKey` see a **present**, non-undefined value, so
the reactive gate in `drawExchange.ts:470-477` does **not** fire — the draw proceeds, blinds
under the stale key, the organizer signs with the *current* key, `finalize()` fails RFC-9474
verification exactly like the original bug, and the member sees an opaque, non-actionable
failure with **no proactive warning anywhere in the client**, because the one mechanism designed
to catch exactly this (C5) has no wiring for this domain. Stale-but-present is strictly worse
than missing, because none of the existing "is this domain sep and is the key absent" gates
(drawExchange's own, or C5) recognize it.

**3 — `publishTokenKeys()` is a single-attempt, un-awaited, un-retried, un-monitored broadcast —
the one thing standing between "flag flipped" and "fleet actually converges" has no safety net
of its own. [MEDIUM, CONFIRMED — novel]**
`organizer-nostr.mjs`'s `publish()` (`:173-183`) opens ONE fresh relay connection, attempts ONE
publish, and returns `{ok:false, message}` on any failure — no retry, no backoff. It is called
exactly twice in the whole codebase: at organizer boot (`organizer-server.mjs:3043`) and inside
`/api/activation`'s POST handler, **not awaited** before the HTTP response returns
(`:2609-2610`, `.catch(e => console.error(...))` only). There is no periodic re-affirmation (no
timer, unlike e.g. `startContentEpochWatcher`'s rotation-driven republish). If this one publish
attempt fails — a Tor hiccup, the relay being mid-SIGHUP-reprocess at that exact moment, the
organizer's own connectivity — the re-sync silently does not happen, is logged only to the
organizer's own stderr (never surfaced anywhere in `organizer-ui.js`/`organizer.html`, confirmed
by grep — the activation tab only reports whether the relay `reloaded`, nothing about the
key-broadcast), and there is no other trigger to retry it short of another organizer restart or
another future `/api/activation` POST. An operator sees "Saved — relay reloaded live" and has
**zero visibility** into whether already-enrolled members actually received the keys the
newly-enforced flag now requires. This compounds finding #2: the one client-side safety net that
could catch a resulting stale key (C5) doesn't cover the domains most exposed to this failure
(space-write/media).

**4 — All 7 purposes draw against ONE shared per-credential, per-epoch quota + request cap —
turning on a new token-gated surface adds competition, not capacity, with no operator warning.
[MEDIUM, CONFIRMED — corroborates finding #3 in `08-spec-vs-impl-backlog.md`, rate-limit/DoS
angle added here]**
`drawTokensForMember`'s quota state is `draws[credId][epoch] = {used, seen}`
(`organizer-server.mjs:1499,1578,1590,1608`) — **no purpose dimension anywhere in the key or the
shape**. `TOKENS_PER_EPOCH` (default 1000/day, `:56`) and `mailboxPolicy.maxDrawsPerEpoch`
(default 16 distinct requests/day, `:88`) are both spent identically whether the draw is for
`post`, `space-write`, `picture-write`, `audio-write`, or `read`. Direct consequence for THIS
report's focus (rate-limit/DoS, "does enabling X starve legitimate refills"): the moment an
operator flips `space_tokens_required` (or `media_tokens_enabled`) ON, every member's
**existing** posting-token consumption starts sharing the exact same daily ceiling with their
**new** space-write/media-write consumption — with no bump to `TOKENS_PER_EPOCH` prompted or
required by the activation flow, and no dashboard visibility into "this flip just added a new
consumer to the shared pool." Group chat (kinds 9/11/12) in particular has **no per-npub rate
window at all** at the relay (`ratelimit.go` `windowFor` only covers post/comment/channel,
confirmed by `categorize`'s fall-through and the config.go comment "group chat... has NO
per-npub rate window today") — meaning once `space_tokens_required` is on, the shared
1000/day **is the only throttle** a chatty group user has, and a heavy chat day can crowd out
that same day's feed-posting budget. Lens 08 rates the general "shared pool" mechanic itself as
"a scaling ceiling, not a break" under today's batch sizes (100+50+25+25=200 across 4 draws) —
I agree the raw arithmetic is fine at rest; the incremental risk this report adds is the
**activation-day transition**: a member who has already spent close to 1000 that day purely on
feed activity, on the day a new flag flips, gets a same-day, no-warning capacity cut for the
newly-activated surface, and nothing in `/api/activation`'s guardrails (`organizer-server.mjs:
2584-2594`) checks or warns about headroom before allowing the flip.

**5 — Org-config subscription's hardcoded `limit: 30` is a shared, silent ceiling every
kind-30078 doc — including `stiq:token-keys` — depends on for reconnect-time delivery. [LOW-MEDIUM,
THEORETICAL — novel, not token-keys-specific but token-keys rides this rail]**
`subscriptionPlan.ts:870`: `{kinds:[KIND_TAG_POLICY], authors:[organizerPubkey], limit: 30}`, no
`since` — relies on the relay returning **every** distinct addressable `(kind,author,d)` doc up
to 30. Counting actual `d`-tags this organizer publishes today (`signConfig`/`publishTokenKeys`
call sites across `organizer-server.mjs` + `organizer-nostr.mjs`): tag-policy, guide, labels,
post-rules, picture-limits, posting-guidelines, audio-limits, reasons, mod-limits, gov,
community, featured, log-page, ranking, storage, content-epoch, **token-keys**, moderators,
limits, bridges, mirrors, permissions = **22** distinct docs today — comfortably under 30, so
this is dormant risk, not a live bug. But this codebase ships a new `stiq:*` config doc type at
a fast, steady cadence (per the project's own recent history — labels/post-rules/
posting-guidelines/picture-limits/audio-limits/reasons/ranking/storage/bridges/mirrors/
token-keys all look to have landed within a few weeks of each other). Whichever d-tag hasn't
been *re-published* most recently is the one a naive `ORDER BY created_at DESC LIMIT 30` query
would silently drop for a fresh subscriber once the 30-doc ceiling is crossed — and there is
nothing in the client, the organizer, or this magic number's own file that would alert anyone
when that happens. `stiq:token-keys` is exactly the kind of doc that is republished rarely
(only at organizer boot + activation flips) relative to hotter docs like `stiq:content-epoch`
(rotates continuously) — making it a plausible eviction candidate first, not last, once the
count is exceeded.

**6 — The read-domain fingerprint doesn't merely go unpopulated — the wire field doesn't exist,
so C5's read-check is permanently, structurally inert against the real relay (not just
schema-gated-dormant like posting). [LOW, CONFIRMED — corroborates finding #7 in
`08-spec-vs-impl-backlog.md`]**
`relay/internal/config/config.go` has no `ReadIssuerPublicKeys` field at all (confirmed by
grep across the whole `relay/` tree — zero hits). `capabilities.go`'s
`issuer_key_fingerprints` map (`:89-98`) has no `"read"` key; its separate `issuer_keys` map
hardcodes `"read": ""` (`:108`). So `caps.purposeKeyFingerprints.read` will be `undefined` for
literally any response the current relay can ever send — the `fps.read` branches in
`verifyCommunityProvisioning` (`AppRuntime.ts:3207-3213`, including the Trap-2
"relay-advertises-but-invite-lacks-rk" check) are dead code against this relay, full stop, not
merely below a schema threshold. Distinguishing this from posting's dormancy matters for
remediation: posting's gate self-arms on a relay schema bump alone; read's needs the relay to
grow a field it was deliberately never given, which conflicts with the documented design
("reads are metered at the organizer" — config.go:108-109) — so the right fix is probably to
delete the dead `fps.read` client branches rather than try to feed them, unless a future design
change puts read-tokens back on the relay's own admission path.

**7 — `/api/activation`'s guardrails check the config FILE, not the relay PROCESS's actual
loaded key state — a false-safety gap adjacent to finding #1. [LOW-MEDIUM, CONFIRMED — novel]**
`buildActivationState`/the POST guardrail (`organizer-server.mjs:2550-2594`) both call
`readRelayConfig()` (a plain file read) and check `Array.isArray(cfg[k]) && cfg[k].length > 0`.
This can be true even when the **running relay process** never loaded that key (per finding #1
— e.g. the file was edited or a prior SIGHUP-only attempt occurred without a restart). The
guardrail's own error message ("Redeploy the relay with the media write keys first") implicitly
assumes "redeploy" always means a restart, but nothing in the activation code path itself
verifies that, and the dashboard has no visibility into the relay's actual in-memory key state
to cross-check against.

**8 — Rate-limit/DoS: enroll, draw, and unlock share ONE global mailbox sliding window at the
relay; a burst of one kind can delay the others. [LOW, CONFIRMED — direct read of
`ratelimit.go`]**
`categorize()` maps kinds 9020(enroll)/9024(draw)/9026(unlock) all to `catMailbox`
(`ratelimit.go:518-519`), sharing one global `l.mailbox` sliding window
(`MailboxPerMin`, default 240/min, `organizer-server.mjs` `DEFAULT_LIMITS.mailbox_per_min`) on
top of a per-connection sub-cap (`MailboxPerConnPerMin`, default 12/min). This is a reasonable,
well-hardened design overall (per-connection + global, dedup-before-decrypt at the organizer
`mailbox.mjs:436-438`, concurrency shedding `:429-435`, mined-response cost avoided for
drop-eligible requests) — but it means a **legitimate** mass-reconnect (e.g. right after the
relay itself restarts/SIGHUPs for an unrelated activation flip, or a Tor-wide hiccup that drops
every member's circuit simultaneously) produces a burst of wallet-refill **draw** requests
fleet-wide at exactly the moment every wallet needs to refill, competing with any concurrent
**enroll** traffic for the same 240/min ceiling. `drawExchange.ts`'s own retry design
(`DEFAULT_ATTEMPTS=4` fresh sockets per draw, `DEFAULT_BACKOFF_MS=3s`) amplifies this during
exactly the reconnect-storm scenario it exists to survive. Not a bug — a design tradeoff — but
worth flagging as the mechanism most likely to make an activation flip's aftermath (finding #4)
feel worse than the raw quota numbers suggest, since a reconnect storm and a fresh flag flip are
likely to coincide operationally (an operator flips a flag, which SIGHUPs the relay, which is
exactly the kind of event that can cause client-side reconnects).

**9 — New-member and existing-member convergence is, itself, solid. [POSITIVE — CONFIRMED,
stated for completeness since it was an explicit focus question]**
Traced end-to-end: a short (key-less) join code leaves every purpose-key field absent
(`community.ts:98-101`), a full code inlines whatever the organizer currently holds
(`join.ts:481-514`), and **both** converge through the identical `stiq:token-keys` +
`applyOrgConfig` rail on the very next connect — there is no separate "first sync" code path
for new members, and no evidence of a race where enrollment completes before the org-config
subscription is active (the same `subscriptionPlan.ts` filter set is built once
`organizerPubkey` is known, which a join code always carries). This is the ONE piece of the
"coverage" question that generalizes cleanly with no caveats found.

---

## 3. Better practices / smoother-system recommendations

1. **(Finding #1) Make relay-side issuer-key reload complete and symmetric with space-write.**
   Concur with lens 02's recommendation: add `postingIssuers`/`pictureWriteIssuers`/
   `audioWriteIssuers`/`bindingIssuers` to `Reloader.Apply`, mutex-guard those fields like
   `spaceWriteIssuers` already is, and add a `capabilities_test` asserting *advertised fingerprint
   set == enforced key set* for every domain after `Apply` — turning this from a per-incident fix
   into a structural invariant a future new kind inherits automatically.
2. **One key-distribution primitive, audited by a single generalized test.** The client half
   (`tokenKeys.ts` + `applyOrgConfig`) already IS this primitive for adoption; extend the same
   discipline to the relay (recommendation 1) and to **detection**: give `RelayCapabilities.
   purposeKeyFingerprints` a field per domain the relay actually advertises (today that's
   posting/binding/space_write — add `spaceWrite`), parse all of them in
   `parseRelayCapabilities`, and generalize `verifyCommunityProvisioning` into a loop over
   `{domain, communityKeyField, relayFingerprintField}` triples instead of three hand-written
   `if`/`else if` branches. A new purpose key added in the future should get proactive drift
   detection *for free* by appearing in one table, not require someone to remember to hand-wire
   a fourth `else if`.
3. **Self-checking activation, not silent-failing activation.** `/api/activation`'s POST handler
   should (a) await `publishTokenKeys()` and surface its `{ok, message}` in the HTTP response and
   the dashboard UI (today it's a detached `.catch(console.error)`, invisible to the operator);
   (b) cross-check the guardrail against the relay's **live** advertised fingerprints (a quick
   NIP-11 fetch) rather than only the config file, closing finding #7; (c) log/surface a hard
   warning — mirroring lens 02's recommendation #6 — whenever a capability is about to be
   advertised (`media_write_domains`, `space_tokens_required`) but the corresponding enforced key
   set is empty, so the exact swk-class mismatch is caught at flip-time instead of at the first
   member's draw failure.
4. **Give the shared draw quota a headroom check, or split it.** Short of the larger
   per-(credential,purpose,epoch) redesign lens 08 flags as a spec-drift item, the activation
   guardrail could at minimum warn "N members are already above M% of today's shared token quota
   from posting alone — space-write/media will compete for what's left today" using data the
   organizer already has (`draws.json`). Cheaper and more robust: bump `TOKENS_PER_EPOCH`
   automatically (or prompt to) whenever a new domain's flag flips on for the first time.
5. **Decouple the org-config doc count from a hardcoded magic number.** Either paginate/chunk the
   `stiq:*` subscription (multiple REQs keyed by known d-tag groups) or bump `limit` well above
   the current+projected doc count with a comment cross-referencing the organizer's own doc-type
   enumeration, so `stiq:token-keys` (and every other config doc) can't be silently evicted by
   sheer count as this fast-shipping project keeps adding `stiq:*` types.
6. **Delete or repair the dead `fps.read` client branches (finding #6).** As written they're inert
   against every relay in this repo; leaving inert-looking-armed code is worse than removing it —
   a future engineer will reasonably assume the read-domain has the same protection posting does.
7. **Retry-with-backoff for `publishTokenKeys`/`publish()`**, mirroring the pattern
   `drawExchange.ts` already uses for its own Tor round-trip (fresh socket, bounded attempts,
   backoff) — the exact same unreliable-transport problem, already solved once in this codebase
   for a symmetric case, not yet applied to the broadcast that fixes drift.

---

## 4. Cross-cutting notes for the synthesizer

- **Triangulated confidence**: three independent lenses (this one; `02`'s spend/verify trace;
  `01`'s draw/mint trace) each arrived at a piece of the *same* underlying architectural gap —
  the swk fix was a point fix, not a generalized one — from three different entry points
  (relay Go internals here and in 02; client draw-time gating in 01; client capability-parsing
  here). That convergence, not any single file:line, is the strongest evidence this is real and
  should be the headline finding across all reports that touch key distribution.
- **Two distinct flavors of "unprotected," worth keeping separate in any remediation plan**:
  (a) posting (`pk`) has protection code that's *dormant by design* (schema-gated, arms itself
  once the relay bumps `schema_version`, zero new client code needed) — a sequencing issue; (b)
  space-write/media have *no protection code at all* (the type doesn't have the field) — an
  actual gap needing new code. Don't let "it's all just C5 being schema-gated" become the
  synthesized takeaway; #6/#2 above are structurally different from #1's dormancy.
- **The client+organizer key-adoption pipeline is genuinely well-built and fully generalized** —
  if the synthesis is looking for "what's actually solid here, don't re-litigate it": `tokenKeys.
  ts`'s `ISSUER_KEY_FIELDS` table + `applyOrgConfig`'s `TOKEN_KEYS_D_TAG` case + `publishTokenKeys`'s
  all-seven-keys-together broadcast is a clean, uniform, fail-closed primitive that already treats
  every purpose identically and needs no changes for coverage. The gaps are downstream of it
  (relay enforcement) or upstream/adjacent to it (whether the broadcast reliably fires at all,
  whether the client proactively detects staleness before a draw).
- **Prod today** (per MEMORY: only `space_tokens_required` ON) means findings #1/#2/#7 are
  currently *latent* for picture/audio/posting — they will not bite until `media_tokens_enabled`
  or a posting-key rotation is actually attempted via the dashboard's SIGHUP-only path. That is
  precisely the moment this report exists to warn about, and precisely the sequencing lens 08's
  backlog item #1 ("prod activation flips are the only thing between built and working") already
  flags as the project's biggest near-term risk surface generally.
- **Nothing found here touches anonymity/unlinkability** — this lens is purely about operational
  convergence (does everyone agree on the same key/flag, live). No finding above changes who can
  learn which member drew or spent a token.
