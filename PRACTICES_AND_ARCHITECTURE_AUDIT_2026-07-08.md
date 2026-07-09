# STIQ — Programming Practices & Tri-Party Architecture Audit
**Date:** 2026-07-08 · **Scope:** relay (Go) + organizer dashboard (Node), and the organizer↔relay↔client relationship. Client internals explicitly out of scope — the client appears only as a party to the wire contract.

**Approach:** fresh-start. The codebase was read as if for the first time, with no deference to existing choices. Twelve agents (Opus + Sonnet) audited five lenses; every load-bearing *behavioral* claim was then handed to an independent adversarial verifier told to **refute** it against source. **Result: 14 of 15 verified claims CONFIRMED, 1 PARTIAL (an overstatement corrected), 0 refuted.** Findings below are marked `[CONFIRMED]` where a verifier reproduced them against source, and `[latent]` where the defect is real but the feature currently ships dark.

---

## Executive summary

STIQ's *hard* engineering — the parts that are genuinely difficult — is well above average. Blind-RSA is byte-for-byte identical across three languages using two vetted Cloudflare libraries; issuance and token-draw are crash-idempotent and concurrency-safe with real reproduction tests; the relay is fail-closed by construction with documented lock ordering and bounded resource caps; config carries replay-downgrade protection. This is a team that knows how to do the hard things.

The gaps are concentrated in the **substrate around** that good work, and they cluster into two root causes:

1. **There is no shared source of truth for the wire protocol.** Every event kind, tag name, compact-JSON config field, default-limit number, PoW value, and bootstrap-code grammar is hand-copied across Go structs, TypeScript constants, and Node object-literals. `proto/README.md` — the nominal authority — is decorative and stale (documents ~10 of ~40 kinds, calls the community code "v2" when it is at v4, omits the entire mailbox family). Synchronization is pure discipline, so **drift is the default state**, not a risk. This root cause produced a *confirmed cross-component break* (the read-meter feature the client and organizer both implement is rejected by the relay), a *security control the relay never enforces* (moderator permission scopes), and a *deploy footgun that silently bricks all posting* (token domain separation).

2. **The operational substrate under both services is thin.** The organizer has no atomic writes anywhere across ~18 JSON state files and silently degrades **open** on corruption (a corrupt `draws.json` resets everyone's mint quota to zero-used; a corrupt `moderators.json` publishes an empty roster). Neither service handles `SIGTERM` — the relay's Badger DB is *never* cleanly closed. The organizer's moderation-root **secret key is committed to git**. The deploy installer rewrites the relay config wholesale on every "idempotent" re-run, silently reverting security flips.

Both root causes are fixable without touching the good cryptographic core. This report ends with a phased roadmap that leans on the team's own dark-launch discipline.

---

## Confidence & method

| Lens | Agent(s) | Output |
|---|---|---|
| Relay Go best-practices | Opus | structure, errors, concurrency, persistence, testing |
| Organizer Node best-practices | Opus | architecture, async, state, security hygiene |
| Relay ops/testing | Sonnet | test gaps, config/deploy, observability, runtime safety, deps |
| Organizer ops/robustness | Sonnet | state durability, lifecycle, mailbox, keys, migration |
| Tri-party architecture | Opus | contracts, versioning, trust, failure semantics |
| Contract inventory + drift | Sonnet | full kind/config/limit tables, 11 drift findings |
| Crypto parity (deep-dive) | Opus | blind-RSA / key-encoding / domain-sep / PoW across 3 langs |
| Two-organizers (deep-dive) | Opus | Go vs Node organizer capability matrix |
| Deploy invariants (deep-dive) | Opus | stiq-up.sh + systemd + cross-component env |
| Type/data-model (deep-dive) | Opus | relay type design + organizer data model |
| Contract-registry (deep-dive) | Opus | what a contract-first design should own |
| Adversarial verification | Opus + Sonnet | 15 claims, each an independent skeptic told to refute |

**Verification ledger (15 load-bearing claims):** 14 CONFIRMED, 1 PARTIAL, 0 refuted — see the appendix. The single PARTIAL corrected an *overstatement*: a fresh `stiq-up.sh` deploy does **not** break posting (domain-sep ships off by default); the real defect is the absence of a coordinated *enable* path.

---

# Part A — Engineering practices

## A1. Relay (Go, `relay/`)

### Critical / Important

**R1 — No graceful shutdown; Badger is never `Close()`d.** `[CONFIRMED · important]`
`main()` traps only `SIGHUP` ([relay/main.go:88](relay/main.go:88)); `defer closeStore()` — the sole caller of `db.Close()`, the GC-ticker stop, and the spent-set close ([main.go:59](relay/main.go:59)) — is unreachable, because `server.ListenAndServe()` blocks and its only non-blocking exit is `log.Fatal`→`os.Exit`, which skips deferred functions; an external `SIGTERM` uses the default OS disposition, which also skips defers. Every deploy/restart is a hard kill relying on Badger WAL replay. **Fix:** trap `SIGTERM`/`SIGINT` → `server.Shutdown(ctx)` → explicit `closeStore()` (not via `defer`).

**R2 — Member `Bind` is non-atomic across two stores; a disk error permanently burns a credential.** `[CONFIRMED · important]`
On the persistent Badger path (production, whenever `DataDir` is set), `Bind` durably commits the token *spent* before it sets `bound[pubkey]=true` and `save()`s the JSON ([relay/internal/membership/store.go:197](relay/internal/membership/store.go:197)). A `save()` error returns terminal ([membership.go:441](relay/internal/policy/membership.go:441)); the client retries, `IsSpent`→true → "already used" → **permanent lockout, one credential destroyed**. Boot cannot reconcile: the binding token's Badger value carries no pubkey, so it's structurally impossible to know whom to re-bind. The `DataDir`-less inline path *does* spend+bind+save under one lock — the asymmetry hides the bug. **Fix:** single atomic Badger commit (or persist the pubkey for boot reconciliation); set `SyncWrites` on the SpentSet.

**R3 — `config.ParseIssuerKeys` (sole token trust root) has zero tests; `organizer_pubkeys` are unvalidated → silent organizer lockout.** `[CONFIRMED · important]`
Issuer keys are validated at parse (≥2048-bit, F4 exponent) — good — but that validator has no test. Meanwhile `organizer_pubkeys` get *no* format check in `config.Load` ([config.go:141](relay/internal/config/config.go:141)); they're inserted verbatim into a map and matched by exact string equality against canonical 64-char lowercase-hex `event.PubKey` ([organizer.go:238](relay/internal/policy/organizer.go:238)). A mixed-case/typo'd/whitespaced key silently never matches → the organizer is locked out of publishing config and every organizer-exempt action, with **no startup error**. **Fix:** validate organizer pubkeys (hex, len 64) at load, fail loud; add tests for `ParseIssuerKeys`.

**R4 — Bare errors from the ~300-line `relayapp.New` constructor.** `[important]`
Every subsystem-init failure returns the raw error ([relay.go:136–282](relay/internal/relayapp/relay.go)); a failed boot prints `relay: open …: permission denied` with no indication whether it was the event DB, spent-set, groups file, or a key parse. **Fix:** wrap with `%w` + subsystem prefix.

**R5 — `bytes_per_token` hot-reload is dead code.** `[CONFIRMED · important]`
`UpdateBytesPerToken` claims (comment) to be "used on SIGHUP hot-reload" but has zero callers; `Reloader.Apply` reloads organizers + `blind_required` but never bytes-per-token ([relay.go:45](relay/internal/relayapp/relay.go:45)). Editing `bytes_per_token` + `SIGHUP` silently no-ops while the sibling `blind_required` flip *does* apply. **Fix:** wire it into `Apply`, or delete the alias and document restart-only.

**R6 — Committed diagnostics drop-in bricks the whole relay.** `[CONFIRMED · important]`
`relay/deploy/stiq-relay-diagnostics.conf` enables diagnostics but omits `STIQ_RELAY_DIAGNOSTICS_TOKEN`; `startDiagnosticsServer` errors without a token, and that error path is `log.Fatalf` which kills the **entire process** before `relayapp.New` ([main.go:51,183](relay/main.go:51)). An operator who drops the file in without separately supplying the token takes the community offline. **Fix:** ship the token with the drop-in (commented), or degrade just the endpoint.

**R7 — Spent-posting-token Badger DB grows forever (TTL=0).** `[important]`
`postingTTL()` returns 0 ([spentset_badger.go:296](relay/internal/membership/spentset_badger.go:296)) — every distinct spent per-post token is written permanently, scaling with *all posts ever made*. The single largest unbounded-growth risk; deliberately deferred until epoch-bound tokens ship, but it *will* grow without bound until then. **Fix:** epoch-bound TTL.

**R8 — CI runs tests without `-race`.** `[important]`
The codebase deliberately contains goroutine-race tests (`TestBadgerSpentConcurrentOneWinner`, `TestConcurrentConfigApplyOrderMatchesRecord`) — running them without `-race` defeats their entire purpose. **Fix:** add `-race` to the `go test` invocation; collect coverage.

**R9 — Repo hygiene: committed binaries + dead incident scripts with prod credentials.** `[important]`
Four platform binaries (~60 MB incl. two near-duplicate 23 MB Linux relays) are git-tracked; `.gitignore` covers only `relay/stiq-relay`/`.exe`. `relay/deploy/` holds **12 dead paramiko scripts** that hardcode the production IP `43.98.175.213` and connect as `root` with password auth (already stale — server is key-only now). **Fix:** `git rm --cached` the binaries, gitignore `*.exe`/`stiq-relay-*`, ship via CI/releases; delete or archive the incident scripts (they document production topology in history).

**R10 — Foundational dependencies archived upstream; Badger behind a relevant GC fix.** `[important]`
`khatru` and `go-nostr` GitHub repos are archived in favor of a new, breaking-API namespace (`fiatjaf.com/nostr`); the two must migrate in lockstep (a coordinated project, not a version bump). Badger is three releases behind v4.9.3, whose notes include "prevent deleted key reappearing after value-log GC" — directly relevant since this relay runs `RunValueLogGC` on a 15-min ticker and depends on NIP-09 deletion durability. **Fix:** bump Badger now + re-run the badger tests; scope the khatru/go-nostr migration as backlog.

**R11 — Type design: `0 = unlimited` footgun, primitive obsession, stringly-typed enums.** `[important/nice]`
The safe absent-vs-zero `*int` pattern is used for *only* the two mailbox caps ([organizer.go:798](relay/internal/policy/organizer.go:798)); the post/comment/channel windows remain bare `int`, so a published `posts.daily:0` reads as **unlimited**, the exact inversion of "freeze posting." `config.go` even mixes the *opposite* convention two fields away (`0` = use-default). `Bind(tokenID, pubkey string)` takes two transposable strings; `TokenID`/`Pubkey`/`EventID`/`GroupID` are all bare `string`. `govRules.channelCreate` is an unvalidated string — a `cc:'orgs'` typo falls through to allow-all channel creation. **Fix:** uniform `*int` (or a `Cap` type); named ID types; typed `ChannelCreateRule` enum validated at parse.

### Relay — done well
Fail-closed by construction (refuses to start without an issuer key, on non-loopback bind, or with pprof un-tokened); `writeFileAtomic` (temp→chmod→fsync→rename) for membership/groups JSON; documented lock ordering (`applyMu`→`mu`) with a bounded CAS conflict-retry loop; bounded resource discipline everywhere (negentropy cap, per-connection deletion cap, Safe-Browsing cache+semaphore+QPS); connection-scoped counters released on `OnDisconnect` *and* backstopped by an idle sweep; injectable clocks/keys throughout; `go vet`-clean; RSA issuer-key validation at parse; monotonic per-group state timestamps.

---

## A2. Organizer dashboard (Node, `issuer/`)

### Critical

**O1 — The organizer's moderation-root secret key is committed to git.** `[CRITICAL]`
`issuer/organizer_nostr.json` holds `skHex` — the secret key that signs the moderator roster, permissions, limits, governance, and every config event the relay and all clients honor unconditionally. It was added in commit `497d9e0`, is still tracked at HEAD, and `.gitignore` explicitly does *not* ignore it ("shared TEST setup"). `deploy/README.md`'s literal instructions would carry it into a production deployment. Anyone with repo access can forge the moderation root for any community deployed from this tree without regenerating. No `chmod` is applied even to a freshly-minted one. **Fix:** gitignore it, purge from history, regenerate per-deployment, `chmod 600` at write; fixtures under an obviously-fake path.

**O2 — No atomic writes anywhere; corruption degrades *open* on security state.** `[CONFIRMED · critical]`
All ~18 state files use bare `writeFileSync(path, data)` — no temp+rename, no fsync. Loaders silently fall back to a permissive default on any parse error, with no logging:
- `loadDraws()` returns `{}` on corrupt `draws.json` ([organizer-server.mjs:567](issuer/organizer-server.mjs:567)) → every member's per-epoch mint quota reads as zero-used → **unlimited token minting** until noticed. `saveDraws()` swallows write errors in an empty `catch {}` ([:570](issuer/organizer-server.mjs:570)) → the draw response is returned while the quota increment is silently lost. `[CONFIRMED]`
- Corrupt `moderators.json` → dashboard shows an empty list → a publish de-mods the entire community.
- `content_epochs.json` is worse — see O3.

**Fix:** one `writeJsonAtomic` helper (temp+fsync+rename, `.bak` for irreplaceable material); fail-loud on corrupt security-state load; never return success on a failed security-state write; sanitize-on-read, not just on-write.

**O3 — Corrupt `content_epochs.json` irrecoverably destroys every past epoch key.** `[CONFIRMED · critical · latent]`
Each `K_E` is `randomBytes(32)` with **no** master-key derivation ([contentEpochKeys.mjs:27](issuer/contentEpochKeys.mjs:27)); `defaultLoad` swallows any error and returns a fresh empty state, then mints epoch-0 and **overwrites** the corrupt file ([:33,70,80](issuer/contentEpochKeys.mjs)) — every prior epoch's key gone forever, silently, with a single non-atomic write and no `.bak`. **Currently latent:** the feature ships dark (only epoch 0 exists, no live sealed posts), but it becomes a real, unrecoverable data-loss event the moment content-encryption is switched on and epochs rotate. **Fix before leaving dark:** derive `K_E` from a backed-up master via HKDF (re-derivable), or at minimum atomic-write + `.bak` + fail-loud.

### Important

**O4 — `community_key.b64` write error is swallowed → key never persisted → different key on next restart.** `[CONFIRMED · important]`
`loadOrMintCommunityKey` wraps the write in `try{}catch{}` (empty catch) and returns the in-memory key regardless ([organizer-server.mjs:175](issuer/organizer-server.mjs:175)); on a failed write, the next restart mints a *different* shared membership secret, permanently splitting blind-post attribution (old members hold the old key; there is no revoke/rotation). **Fix:** read-back-verify after write; fail loud if persistence failed.

**O5 — Mailbox mines PoW synchronously on *every* response, stalling the dashboard.** `[CONFIRMED · important]`
`sendResponse` calls the synchronous, unyielding `for(;;)` `mine()` loop for enroll **and** draw **and** unlock ([mailbox.mjs:364](issuer/mailbox.mjs:364)) — not just enrollment. The HTTP dashboard and mailbox share one event loop ([organizer-server.mjs:1529,1535](issuer/organizer-server.mjs:1529)), and Node has no preemption, so a burst of draws blocks login/panel loads for the full mining duration; the `maxConcurrent` cap doesn't help because CPU-bound sync work doesn't overlap. **Fix:** `worker_thread`, or a periodic `setImmediate` yield in the mining loop.

**O6 — No process-level error handling or graceful shutdown; `mailbox.stop()` is never wired.** `[important]`
No `uncaughtException`/`unhandledRejection` handlers (any rejection in the many async routes kills the process), no `SIGTERM`/`SIGINT` handler; `startMailbox` returns a `{stop}` handle the caller drops ([organizer-server.mjs:1535](issuer/organizer-server.mjs:1535)), so the last ~2 s of processed-request IDs never flush → redundant re-decrypt/re-PoW on restart. **Fix:** process handlers + a SIGTERM path that closes the server, stops the mailbox, flushes state.

**O7 — 1551-line god-object server with ~19 duplicated config endpoints.** `[important]`
One 540-line `if/else` router inlines routing + validation + wire-encoding + persistence + publish; ~15 config resources repeat the identical 8-line block, so adding a body cap / audit line / atomic write must be done 15× and is easy to miss on one. **Fix:** a table-driven config registry `{path, dTag, load, save, sanitize, toWire}[]` behind one generic handler.

**O8 — `npm test` runs 4 of 9 tests, omitting the security-invariant suites.** `[important]`
The `test` script excludes `draw_concurrency_test`, `draw_idempotency_test`, `origin_csrf_test`, `token_domain_sep_test`, `roundtrip_test` ([package.json:10](issuer/package.json:10)) — precisely the concurrency (#15), CSRF, and domain-separation (#3/#4/#29) invariants; the key-independent ones would run in any CI. The entire HTTP/auth/`sanitizeX` layer is untested. **Fix:** run all key-independent tests; extract sanitizers into a tested module.

**O9 — No schema version → rollback silently strips newer config fields.** `[CONFIRMED · important]`
Every `sanitizeX` builds a fresh object literal with only the fields the running code knows ([organizer-server.mjs:351](issuer/organizer-server.mjs:351)); rolling back the server and saving any dashboard panel drops fields the older code lacks, permanently, on the first write. No `v` field anywhere. **Fix:** add a schema version to each store; migrate on it.

**O10 — `/api/sign-tokens` accepts a 64 MB body and `JSON.parse`s it on the event loop.** `[important]`
The default quota is ~344 KB; the cap is 64 MB ([organizer-server.mjs:1147](issuer/organizer-server.mjs:1147)). A single authenticated session can block the one thread serving anonymous Tor mailbox traffic for seconds. **Fix:** cap to a realistic multiple of `TOKENS_PER_EPOCH × token-size`; reject early on `Content-Length`.

**O11 — Secret files written without `chmod 600` (except the purpose keys).** `[important]`
Only `post_token_key`/`read_token_key` get `chmodSync(0o600)`; `organizer_nostr.json` and `community_key.b64` are written under the umask (typically world-readable). **Fix:** `chmod 600` on every secret at write.

**O12 — Untyped JS is the unchecked producer for the strongly-typed relay consumer.** `[important]`
The most security-critical process in the system is untyped `.mjs`; every compact wire object (`ct/mem/max/…`), mailbox payload, and on-disk record is bare object-literal access. A typo'd key (`cc`→`c`, `channel_create` instead of `cc`) publishes fine and the relay's `json.Unmarshal` silently drops it to a zero-value, disabling the control. **Fix:** convert `issuer/` to TS, or at minimum `// @ts-check` + shared JSDoc typedefs mirroring the Go structs field-for-field.

**O13 — Config publish is fire-and-forget; no health endpoint.** `[important]`
`publish()` opens a connection, sends once, closes; on failure the config is saved locally but never reaches the relay, with only a transient dashboard `⚠`. No `/health`/`/api/status` to tell whether the mailbox is connected, Tor is up, or the last publish landed. **Fix:** persist published-vs-pending + retry on reconnect (reuse the mailbox's reconnect machinery); add an authenticated status endpoint.

**O14 — Two major versions of `ws` loaded in one key-holding process.** `[CONFIRMED · nice-to-have]`
`mailbox.mjs` imports `ws` (^8) from `issuer/node_modules`; `organizer-nostr.mjs` imports `../client/node_modules/ws/index.js` (7.5.11) for a `WebSocket` global ([organizer-nostr.mjs:32](issuer/organizer-nostr.mjs:32)) — both loaded at startup in the process holding every private key. (Also a hidden build coupling: the organizer imports nostr-tools/blindrsa-ts/ws from the *client's* `node_modules`.) **Fix:** a single `ws` in the issuer package; drop the client-node_modules reach-through.

### Organizer — done well
Blind-sign idempotency with careful reserve-before-await + deterministic re-sign + signer-failure rollback (unit-tested); the `withDrawLock` global mutex that closes a real cross-credential lost-update race (with a reproduction test); the mailbox delivery-ack contract (waits for the relay's NIP-01 `OK` before consuming, releases the dedupe claim on failure so retries recover); anti-amplification `dropInvalid` (no mined+signed reply to unauthenticated/malformed requests); token domain separation proven sound by an invariant test; layered browser-threat defense (timing-safe password compare over fixed-length digests, DNS-rebind check, Origin/CSRF with correct reverse-proxy handling, refuse-to-start-without-password).

---

# Part B — The organizer ↔ relay ↔ client relationship

The three components communicate almost entirely via **Nostr events over a Tor onion**, plus one **direct filesystem coupling** (the organizer writes the relay's `config.json`). The transport is reasonable; the *contract* is the problem.

## The seam, as built
- **Client ⇄ Relay:** Nostr WebSocket over Tor, per-request circuit isolation, onion-only. Relay is loopback khatru fronted by a Tor v3 HS.
- **Organizer → Relay, three channels:** (1) signed kind-30078 config events (best-effort), (2) a Nostr "mailbox" over Tor for enroll `9020→9023` / draw `9024→9025` / unlock `9026→9027`, (3) a **direct write** of `/etc/stiq-relay/config.json` on the shared host.
- **Organizer ⇄ Client:** never direct — bootstrap via out-of-band community code (`stiq:community:N;…`) + join code (`stiq:join:1:…`); everything else rides the relay.
- **Two organizers:** the live **Node** `issuer/organizer-server.mjs` and a dead **Go** `relay/cmd/organizer/main.go`.

## B — Critical

**T1 — No single source of truth for the protocol; `proto/` is decorative and stale.** `[CRITICAL]`
`client/src/nostr/events.ts:2` cites `proto/README.md` as authority — a prose comment no tool checks. `proto/` documents ~10 of ~40 kinds, calls the community code "v2" (it is v4), and omits the mailbox/draw/unlock family, NIP-53 channels, voice, polls, private-space keys, and NIP-29 group state. Referenced by exactly one code comment and zero build/test/codegen steps. **This is the root cause of every drift finding below.** **Fix:** stand up a `/contracts` registry (below) as the real authority; demote `proto/` to a human overview that points at it.

**T2 — Compact-JSON config field maps are triplicated by hand — a renamed key silently disables a security control.** `[CRITICAL]`
The abbreviated wire keys (`ncd/nl/nc/cc`, `ct/pin/mem/max`, `mn/mx/lr`, …) for `stiq:gov`/`limits`/`tag-policy`/`post-rules`/`mod-limits`/`community` are declared three times: a Go struct json-tag ([organizer.go:694–800](relay/internal/policy/organizer.go)), a TS parser reading `raw.ncd/…`, and a Node object-literal that writes them. Node is the sole writer; relay and client are independent readers. A rename or added key that misses one side unmarshals to a zero-value with no error — e.g. `gov.cc`→`c` turns "only org may create channels" wide-open. **Highest drift surface in the system.**

**T3 — Event-kind numbers are triplicated across languages *and* duplicated inside the relay.** `[CRITICAL]`
`DefaultAllowedKinds` (a hand-maintained Go `[]int`), the named `Kind*` consts in `membership.go`, a *separate* `9020/9024/9026` block in `ratelimit.go`, the client's `Kind` enum + per-family `KIND_*` constants, and Node's `mailbox.mjs` re-declarations are all bare literals with nothing asserting `9024==9024==9024`. `ratelimit.go` and `membership.go` even hardcode `9020/9024/9026` twice *within the relay*.

**T4 — The read-meter kinds 9026/9027 are implemented by client + organizer but rejected by the relay.** `[CONFIRMED · latent]`
The client sends 9026 (throwaway key, token inside NIP-44 content, no `stiq_token` tag) and the organizer answers 9027, but `membership.go`'s `RejectEvent` has **no branch** for 9026 — it matches none of the special-kind cases, isn't a blind-content kind, isn't the organizer key, isn't bound, and falls to the terminal `"blocked: not a member"` ([membership.go:289](relay/internal/policy/membership.go:289)). The membership hook runs *before* the rate limiter, so `ratelimit.go`'s `kindUnlockRequest=9026`→`catMailbox` mapping (with a passing test) is dead code — two relay subsystems disagree about whether the kind exists. Independently confirmed by three agents. **Currently dark** (`runReadUnlock` has no production caller), so a dormant completeness gap, not a live bug — but the feature *cannot* be switched on without a relay change.

**T5 — The installer rewrites `config.json` wholesale on every "idempotent" re-run, silently reverting security flips.** `[CRITICAL]`
`stiq-up.sh` produces the relay config with an unconditional `cat >` heredoc emitting a fixed field set ([stiq-up.sh:387](deploy/stiq-up.sh:387)); it never reads the existing file. Any field not in the heredoc — `safe_browsing_api_key` (which the dashboard itself writes), `blind_required`, `bytes_per_token`, `posting_issuer_public_keys`, `max_limit` — is dropped on the next `bash deploy/stiq-up.sh`. **Failure:** operator flips `blind_required=true` (closing the deanonymization/anti-spam bypass) and sets the Safe-Browsing key; a later re-run to update the binary silently reverts both, with a green smoke test. **Fix:** merge-not-clobber (read existing, update only installer-owned keys, atomic rename); document installer-owned vs dashboard-owned fields.

**T6 — Token domain separation is a three-place coordinated flip with no cross-check; the installer offers no coordinated enable path.** `[CONFIRMED as mechanism · PARTIAL on framing]`
Separation is three independent RSA keypairs (K_enroll/K_post/K_read), wired identically into organizer env, relay config, and client join-code — with nothing cross-checking them. The organizer signs posting tokens under K_post only when `STIQ_TOKEN_DOMAIN_SEP=1`; the relay verifies against `posting_issuer_public_keys` only if set, else falls back to K_enroll; `stiq-up.sh` never writes `posting_issuer_public_keys`. **Verification correction:** a *fresh* deploy does **not** break — the installer never sets the flag, so default is internally consistent. The real defect: enabling the organizer flag alone (a deliberate, documented-as-coordinated change) **bricks all posting** because every K_post token verifies against K_enroll and is rejected as "invalid blind-post token" — and *nothing logs the key mismatch*. Worse, "fixing" it by adding K_post into `issuer_public_keys` re-opens the Sybil hole (binding keys also fall back to issuers). **Fix:** installer flag that injects the posting/binding keys + a preflight assertion + relay NIP-11 key-fingerprint advertisement the client checks.

## B — Important

**T7 — `stiq:permissions` is published and client-enforced but the relay never reads it.** `[CONFIRMED · important]`
The organizer publishes per-moderator action scopes and the client enforces them, but the relay's ConfigHolder parses exactly six d-tags (`moderators, limits, tag-policy, post-rules, gov, mod-limits` — [organizer.go:555](relay/internal/policy/organizer.go:555)); there is no `stiq:permissions` constant in `organizer.go` at all. `checkModAction` gates only on roster membership + `mod-limits` counts, **not** per-action scope. A moderator granted only "hide" can ban/lock/retag/pin by signing raw events; the relay accepts them. Triple-confirmed. (The organizer's own code comment even claims "the wire shape the client + relay read" — the relay does not.) **Fix:** enforce scopes in the relay, or rename them "advisory" and stop calling them scopes. Moderation authority on a privacy platform should be enforced where it's held.

**T8 — Tag-scopes (`tsc`) and author-note length (`anmx`) are client-enforced, relay-ignored.** `[important]`
The relay's `tagPolicyJSON` has no `tsc` field and `postRulesJSON` has no `anmx` field; `checkPostRules` dispatches only on kind 1/30023, never on the kind-1111 author-note. A raw client can attach scope-restricted tags to the wrong post type or publish an arbitrarily long pinned note. **Fix:** relay-side enforcement (or explicit "advisory" documentation).

**T9 — `BLIND_CONTENT_KINDS` drift.** `[important]`
The client tokenizes channel (42) and live-chat (1311) kinds that the relay *deliberately excludes* from `blindContentKinds` (they're meant to be signed by the bound npub for role-gating). The client wastes tokens on them and, under `blind_required`, the two sides disagree about which kinds must carry a token. **Fix:** one shared list; decide per-kind bound-vs-blind once.

**T10 — Config distribution: fire-and-forget, no schema version, no staleness bound.** `[important]`
`publish()` never throws; on an unreachable relay the config silently doesn't land while the dashboard shows it applied. No config schema version; unknown fields drop silently; the client accepts newest-`created_at`-wins with no expiry. **Fix:** versioned envelope (`{v, schema, payload}`), confirmed-delivery + retry (the mailbox already has this pattern), a config-generation the client/relay expose so an operator can see all three agree.

**T11 — `enroll_pow` is three hardcoded `12`s with no relay advertisement.** `[CONFIRMED · important]`
Client `ENROLL_POW_DIFFICULTY=12`, organizer `STIQ_ENROLL_POW ?? 12`, installer default 12 — kept in sync only by comments; the relay advertises none of it over NIP-11. Raising the relay to 16 silently rejects every shipped client's enrollment. **Bonus finding:** `relay/config.example.json` *and* `relay/deploy/server-setup.sh:104` both set `pow_difficulty:20` with no `enroll_pow`, so `enroll_pow` falls back to 20 while client/organizer mine 12 → copying either **breaks all enrollment**. (Canonical `stiq-up.sh` correctly uses 12.) **Fix:** advertise `enroll_pow`/`dm_pow` in NIP-11; client reads it, treats baked-in 12 as fallback; fix the example + server-setup.

**T12 — No cross-language blind-RSA known-answer vector.** `[important]`
Every blind-flow test mints and verifies *within one language* (Go/circl or Node/blindrsa-ts). A future `circl` or `blindrsa-ts` bump that changes padding/salt/MGF keeps both round-trip tests green while cross-language tokens silently stop verifying → enrollment and posting break in prod with no failing test. **Fix:** commit one language-neutral KAT (fixed key + token + blinded message + finalized signature) verified by both a Go and a Node test.

**T13 — Issuer-key encoding is split (PEM/PKIX vs raw base64 SPKI); domain-sep keys have no PEM path.** `[important]`
Four on-the-wire forms of the same DER bytes exist; the installer papers over one conversion for the enroll key only. The domain-sep purpose keys are emitted only as raw `.b64`, so wiring them into the relay's PEM-only config is a manual re-armor — the loud case dies at boot ("not valid PEM"); the silent case pastes the *wrong* key and every K_post token fails verification forever. **Fix:** emit every public key in PEM + b64 side by side; teach `ParseIssuerKeys` to accept raw-SPKI fallback; make `join.ts` structurally parse the key, not length-check.

**T14 — Two organizers; the Go one is superseded dead code.** `[important]`
`issuer/organizer-server.mjs` is the sole deployed organizer; `relay/cmd/organizer/main.go` is a pre-blind-posting stub with an incompatible enrollment request-code grammar (pasting a real client code crashes it on base64 decode), a divergent on-disk state schema (running it against `issuer/` desyncs invites and can mint a second credential from one invite), and none of draws/mailbox/config-publish/community-codes — yet it still carries audit hardening and a checked-in `organizer.exe`, so it reads as a live alternative and is a security-fix trap. **Fix:** delete `cmd/organizer` + the `.exe`s; keep `cmd/issuer` as the offline signer; document Node as the single organizer.

**T15 — Near-zero cross-seam observability; the client regex-parses organizer prose.** `[important]`
The client parses `NOTICE`/`CLOSED` frames but has no handler for them; cross-component errors arrive as bare human strings; the draw client recovers the quota cap by regex-scraping the organizer's error text (`/at most (\d+)/`). "I can't post" is indistinguishable between wallet-empty, token-rejected, rate-limited, `blind_required` mismatch, weight cap, organizer down, or Tor failure. Reword the organizer's cap error and the client's self-heal silently breaks. **Fix:** a registry-owned structured error-code enum (`TOKEN_PURPOSE_KEY_MISMATCH`, `POW_INSUFFICIENT`, `QUOTA_EXCEEDED{cap}`, …) shared across all three; act on NOTICE/CLOSED.

**T16 — No capability negotiation; forward-compat is ad hoc.** `[important]`
Improvised per-site: `*int` nil-pointer tricks, per-format version ints, hardcoded PoW. A client can't ask the relay "do you enforce `blind_required`? which config schema? which purpose keys? what PoW?" — yet NIP-11 is *already wired end-to-end* (relay advertises limits; client reads `supported_nips`), proving the channel exists. Community/join code parsers also hard-reject any unknown version with no graceful degradation. **Fix:** extend NIP-11 with a `stiq-capabilities` block (schema version, enforced flags, purpose-key fingerprints, PoW difficulties, allowed-kinds digest); client reads it on connect.

**T17 — Deploy smoke test proves only a WebSocket 101 — it catches no cross-component invariant.** `[important]`
The gate is per-event, so the handshake passes regardless of any key/PoW/domain-sep mismatch. The repo already ships `verify_enroll.mjs` (full member side: 9020→mailbox→9023→unblind→9011); the installer never runs it. Also: `enroll_pow` is operator-overridable server-side but the client's is a compile-time constant (no preflight rejects a mismatch), and the checked-in reference systemd units have diverged from the installer-generated ones (missing `STIQ_ONION_AUTH_KEY`, `EnvironmentFile`, `Requires=stiq-relay`). **Fix:** post-start, run `verify_enroll.mjs` + a test blind-post; preflight-reject a non-12 `STIQ_ENROLL_POW`; one source for the systemd units.

## B — done well
Replay-downgrade protection on config (`applyIfNewer` records `(created_at, id)` per d-tag, refuses stale captured events); idempotent restart-surviving issuance + draw collapsing at-least-once delivery to effectively-once; the explicit mailbox delivery contract; fail-closed relay; **disciplined dark-launch of every breaking flip** (`blind_required`, `bytes_per_token`, domain-sep, `private_group_read_auth` all default to pre-change behavior with clients-first notes); **one consistent blind-RSA variant** (RFC 9474 `RSABSSA-SHA384-PSS-Deterministic`) via two vetted Cloudflare libraries; the **weight-cost golden vector** (identical UTF-8 byte-count fixtures on both sides — the exact cross-language-lockstep pattern to generalize); forward-compatible bootstrap codes; pointer-typed limits so an old event falls back to protective defaults; NIP-11 already wired.

---

# The greenfield target (what a fresh start would build)

Two structural additions fix most of Part B at the root:

**1. A `/contracts` registry — the single machine-checked source of truth.** One authored definition of every kind (incl. the 9020–9027 family `proto/` omits), tag name, compact-config field map, default-limit block, PoW/size constant, and community/join-code grammar. It *generates* the Go consts/structs/allowed-kinds slice, the TS enum/parsers/tag exports, and the Node field constants. CI enforces no-drift two ways: (a) regenerate-and-diff, and (b) a **golden-corpus / cross-language conformance suite** — canonical config blobs both the Go and TS parsers must decode identically, a canonical signed blind-post both `isBlindPost` implementations must classify identically, v1–v4 code round-trip vectors, the blind-RSA KAT, and a PoW vector. This is the root fix under T1/T2/T3, the default-limit and tag-literal duplication, and the crypto-glue drift.

**2. A versioned envelope + capability negotiation.** A registry-owned `SCHEMA_VERSION` stamped on every config doc (readers range-check + migrate instead of nil-pointer archaeology), and a `stiq-capabilities` block extending the already-wired NIP-11 doc — advertising enforced flags, **purpose-key fingerprints**, PoW difficulties, and an allowed-kinds digest. The client reads it on connect and adapts (correct PoW, correct purpose key, expects sealed bodies), treating baked-in constants as fallback. This makes the coordinated flips the team currently does by hand *observable and safe*, and lets the three parties deploy independently.

Plus: **delete the Go organizer** (single-organizer); a **shared durability + graceful-shutdown baseline** both services adopt (atomic writes, fail-loud loads, sanitize-on-read, SIGTERM handling); and a **structured error-code contract** replacing prose parsing.

---

# Prioritized roadmap

Leaning on the team's existing dark-launch discipline and replay-protected config: land producer-side machinery dark, verify with vectors, then flip coordinated.

**Phase 0 — deletions & hygiene (no runtime risk):** delete `cmd/organizer` + `.exe`s + the 12 paramiko scripts; purge the committed `organizer_nostr.json` secret + enforce `chmod 600`; turn on tests already written — CI with `-race`, organizer `npm test` running all 9.

**Phase 1 — durability & shutdown baseline (per-service, incremental):** atomic-write + fail-loud-load + sanitize-on-read across organizer state; graceful shutdown both services (relay `SIGTERM`→`Shutdown`→`closeStore`); Bind spend-before-save atomicity + SpentSet `SyncWrites` + spent-token TTL; harden `community_key.b64` (read-back-verify) and re-architect `content_epochs.json` (HKDF + backup) **before** content-encryption leaves dark.

**Phase 2 — contract registry (producer-side, dark):** `/contracts` + generated artifacts + regenerate-diff CI + golden/conformance vectors; demote `proto/README.md`. Land kind-table first, then compact-config maps (highest value), then codes.

**Phase 3 — capability negotiation (additive, backward-compatible):** schema `v` on config docs; `stiq-capabilities` in NIP-11; client reads it. No flip required — this is the machinery that makes later flips safe.

**Phase 4 — config-distribution & installer:** merge-not-clobber `config.json`; invariant smoke test (`verify_enroll.mjs` + test post); reconcile systemd units; preflight-reject non-12 `enroll_pow`; fix `config.example.json`/`server-setup.sh`.

**Phase 5 — the one coordinated three-party flip (domain separation), now safe:** with registry + key-fingerprint capabilities + installer wiring + preflight in place, enabling domain-sep becomes a verified operation. The read-meter (9026/9027) membership-gate fix lands in the same window.

### Top 10 by leverage
| # | Change | Closes | Effort |
|---|---|---|---|
| 1 | `/contracts` registry + generated artifacts + regenerate-diff CI | T1, T2, T3, default-limit + tag drift | L |
| 2 | Cross-language golden/conformance vectors + blind-RSA KAT + PoW vector | T12, config/code drift, PoW-copy drift | M |
| 3 | Atomic-write + fail-loud-load + sanitize-on-read (organizer) | O2, O4 | M |
| 4 | Graceful shutdown both services | R1, O6 | S |
| 5 | Bind atomicity + SpentSet `SyncWrites` + spent-token TTL | R2, R7 | M |
| 6 | Delete Go `cmd/organizer` + `.exe`s; document single organizer | T14, R9 | S |
| 7 | `stiq-capabilities` in NIP-11 + client reads it | T11, T16; makes T6 observable | M |
| 8 | Installer: merge-not-clobber + domain-sep wiring + preflight + `verify_enroll` smoke test | T5, T6, T11, T17 | M |
| 9 | Harden `content_epochs.json` + `community_key.b64` before content-encryption ships | O3, O4 | M |
| 10 | Structured error-code contract + fix 9026/9027 membership gate | T4, T15 | M |

**Bundle-in quick wins (each S):** unify issuer-key encoding (T13); validate `organizer_pubkeys` at load (R3); wire `bytes_per_token` hot-reload (R5); ship the diagnostics drop-in with its token (R6); the committed-secret + `chmod` fixes (O1, O11).

---

# Appendix — verification ledger

Each load-bearing behavioral claim was handed to an independent agent told to refute it against source. **14 CONFIRMED, 1 PARTIAL, 0 refuted.**

| Claim | Verdict | Note |
|---|---|---|
| Relay `Bind` spend-before-save burns credential | CONFIRMED | persistent path (production); no boot reconciliation |
| Relay no graceful shutdown, defer unreachable | CONFIRMED | `log.Fatal`/`os.Exit` + external SIGTERM both skip defers |
| Corrupt `draws.json` → quota reset; `saveDraws` swallows errors | CONFIRMED | degrades open |
| `community_key.b64` write swallowed → different key on restart | CONFIRMED | breaks attribution permanently |
| `content_epochs.json` corrupt → all K_E lost | CONFIRMED · latent | random K_E, no derivation; ships dark today |
| Mailbox mines PoW synchronously on every response | CONFIRMED | stalls shared event loop |
| Two `ws` major versions in one process | CONFIRMED | + client-node_modules reach-through |
| Diagnostics `.conf` bricks whole relay | CONFIRMED | `log.Fatalf` before `relayapp.New` |
| `bytes_per_token` hot-reload is dead code | CONFIRMED | `UpdateBytesPerToken` zero callers |
| Config rollback strips newer fields | CONFIRMED | sanitizers whitelist known keys only |
| `organizer_pubkeys` unvalidated → silent lockout | CONFIRMED | exact-match vs canonical hex |
| **9026/9027 read-meter rejected by relay** | **CONFIRMED** · latent | triple-confirmed; membership before ratelimit |
| Domain-sep deploy footgun bricks posting | **PARTIAL** | fresh deploy is fine; operator-triggered; no coordinated enable path |
| `config.example.json` breaks enrollment (PoW 20 vs 12) | CONFIRMED | + `server-setup.sh:104` has the same landmine |
| `stiq:permissions` not enforced by relay | CONFIRMED | relay parses only 6 d-tags |

*Full agent transcripts and per-finding evidence: workflow `wf_610cf887-b37` journal; deep-dive + verdict dumps in the session scratchpad.*
