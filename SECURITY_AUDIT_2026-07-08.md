# STIQ Security Audit — 2026-07-08

Branch `claude/stiq-security-audit-f2bb0c`. Scope: **security vulnerabilities and security best-practices not applied**, across the three layers — **client** (React Native/TS), **relay** (Go), **organizer/issuer** (Node).

## Method

- **17 finder lenses** (crypto/blind-signature verification, DoS/rate-limit, auth/access-control, injection/XSS, anonymity/deanonymization, secrets/supply-chain, input validation, key storage, Tor leaks, vault/lock/duress, WebView/URL, SQL/store, crypto-primitives) swept all three layers.
- **79 findings** harvested (6 critical, 11 high, 27 medium, 31 low, 4 info). Two lenses (client SQL/moderation, crypto-primitives) were re-run and **corroborated** the set — they added no new SQL-injection or moderation-bypass issues.
- Fixes were **implemented by delegated agents** in file-disjoint scopes, then subjected to an **adversarial review** (6 skeptical reviewers), which found **14 issues** (3 real regressions the fix-authors' own passing tests missed). A **fix-wave** corrected them.
- **Verification (final combined state):** client `tsc` clean; client jest **1,290 tests / 153 suites pass**; relay `go test ./...` all packages `ok` (+ `go vet`/`gofmt` clean); issuer invariant tests pass — including new tests that *prove* the token-domain-separation, cross-credential draw-lock, and CSRF-origin fixes. (Note: the heavyweight `__tests__/App.test.tsx` full-app render suite occasionally times out under parallel load — a pre-existing open-handle flake; it passes in isolation and on re-run.)

## Disposition legend
**FIXED** = implemented + verified · **FLAG-GATED** = mechanism built, off by default, needs coordinated enable · **PARTIAL** = mitigated, residual documented · **DEFERRED** = owner's call (test build; secrets/keys handled later) · **EXCLUDED** = owned by the parallel "fresh-eyes" chat · **REFUTED** = not a real issue.

---

## CRITICAL

| # | Finding | Layer | Disposition |
|---|---------|-------|-------------|
| 1 | Real npub revealed on the same Tor circuit that publishes blind posts → deanonymizes authorship | client | **PARTIAL → FLAG-GATED**. k-anonymity decoy cover-set now mixes the identity-scoped REQs (frozen per-identity pool); a dedicated **isolated publish circuit** for blind posts is implemented behind `ISOLATE_BLIND_PUBLISH_CIRCUIT` (default OFF — needs on-device Tor validation before the flag flip). |
| 3, 4 | No token domain separation → a drawn posting-token replays as a draw credential → **unbounded token minting** | organizer | **FLAG-GATED (open in default build).** See "The one open critical" below. |
| 2 | Production root password committed in the repo | relay/deploy | **DEFERRED** (owner: test build, rotate later). |
| 5, 6 | Organizer Nostr **secret key** (moderation trust-root + mailbox key) committed to repo + git history | organizer | **DEFERRED** (owner). |

### The one open critical — #3/#4/#29 (token minting)
The organizer blind-signs one RSA key for **three** capabilities (enrollment credential, posting token, read token) with no purpose binding. Because RSA **blind** signatures hide the message from the signer, the organizer *cannot* distinguish a drawn posting-token from an enrollment credential — so **no organizer-only fix exists**. The only real fix is **distinct issuer keys per purpose** (K_enroll / K_post / K_read).

That infrastructure is now **built and tested on the flag-on path** (`issuer/token_domain_sep_test.mjs` proves *"posting token cannot be replayed as a draw credential"*, *"read meter is an independent budget"*, *"membership credential cannot post"*), gated behind `STIQ_TOKEN_DOMAIN_SEP` (default OFF → byte-identical to today). Closing it in the **default build** requires a **coordinated rollout**:

1. Organizer: mint K_post / K_read, expose their public keys (already coded).
2. Relay: set `posting_issuer_public_keys=K_post` (new config field added, falls back to `issuer_public_keys`) and `binding_issuer_public_keys=K_enroll`.
3. Client: parse `pk`/`rk` from the join/community code; blind posting tokens under K_post; separate read draw under K_read. **(This client wiring is the one remaining piece of code — not written, since it can't be validated without keys and pairs with the deploy.)**
4. Deploy (atomic per community): provision keys, drain outstanding K_enroll posting tokens, flip `STIQ_TOKEN_DOMAIN_SEP=1` across all three.

Until that rollout, **#3/#4/#29 remain open in the default build** — do not treat them as closed.

---

## HIGH — all FIXED (unless noted)

- **#9/#11** WebRTC real-IP leak in the full-page WebView → neutralized WebRTC (injected before page scripts) + `mediaCapturePermissionGrantType="deny"`.
- **#12/#28** Organizer dashboard DNS-rebinding / no Origin check → Host allowlist (loopback in local mode) + Origin validation on state-changing methods (+ `STIQ_PUBLIC_ORIGIN`/`X-Forwarded-Host` so a reverse-proxy deploy isn't broken).
- **#13** Stored DOM XSS via moderator npub → rebuilt with `createElement`/`textContent`/`addEventListener` (no inline `onclick`) + strict npub validation.
- **#14** Go organizer `/api/sign` unauthenticated blind-signing oracle → HTTP Basic Auth (constant-time) + one-invite-per-signature + rate limit.
- **#15** TOCTOU race in draw quota → per-credential async lock; **plus** (review) global draw mutex fixing the cross-credential whole-file lost-update.
- **#16** Relay accepts per-post tokens as membership credentials → binding verifies against a dedicated key set (`binding_issuer_public_keys`, dark flag; relay half of the domain-separation fix).
- **#17** Organizer config applied with no replay/monotonicity guard → `applyIfNewer` (created_at + id tie-break) under a dedicated apply-mutex (order-correct).
- **#7** Keystore key had no user-auth binding → StrongBox/TEE backing + honest docstrings. **PARTIAL**: full user-auth binding needs a two-key split (background sync must decrypt while locked) — documented follow-up.
- **#8/#10/#18** Emergency/duress wipe left keys/vault/legacy secrets → wipe now clears the vault, **every** keyring slot's key material, the community key (in-memory + stored), content-epoch keys, legacy pre-silo secrets, **and** (review fix) all per-slot/per-community deanonymizing residue (drafts, pseudonym, gradient, DM/social-graph, outbox); `LEGACY_DM_BLOCKLIST` moved to the correct storage API.

---

## MEDIUM — FIXED (highlights)

**Client:** #20 PIN now slow salted **scrypt** (legacy SHA-256 auto-migrates) · #21 PIN attempt lockout (**review fix:** duress PIN still fires the panic wipe even when locked out) · #22 lock-on-background · #23 WebView trust-chrome/Safe-Browsing now tracks redirects (address-spoof) · #24 loopback/RFC1918 nav blocked + **native loopback-subresource bypass closed** (`removeImplicitRules()`) · #25/#19 DM decoy set now CSPRNG + deterministic-frozen (intersection-resistant) · #48 blind-post `created_at` quantized **and clamped ≤ now** (review fix: no future timestamps / dropped posts).

**Relay:** #32/#41 Safe-Browsing proxy now auth-throttled (semaphore + QPS) · #33/#42 server `ReadHeaderTimeout`/`IdleTimeout` (slowloris) · #35 SOCKS handshake deadline · #36/#73 token dedup **before** RSA verify + 256-token cap (CPU amplification) · #37 kind-5 deletions no longer bypass policy — **NIP-09 self-deletion only** (review fix: owner channel-delete restored; cross-author delete rejected) + per-connection deletion-query cap (DoS) · #38 private-group read auth (dark flag, needs NIP-42) · #39 NIP-45 COUNT scoping · #40 NIP-29 management rate-limited before the fsync/re-sign · #43 kind-9026 mailbox rate-limit.

**Organizer:** #26/#66 login throttle (window-cap + escalating delay — *not* a hard lockout, which over a shared-loopback onion would let an attacker lock out the operator) · #27 request body-size caps · #29 read meter independent of posting budget (domain-sep) · #31 mailbox unlock drop-on-invalid · #34 Safe-Browsing verdict-cache timing oracle (documented tradeoff).

---

## LOW / INFO — FIXED (highlights)

#45 clipboard key auto-clear + on-close · #47 read-unlock epoch-match check · #49 SOCKS per-session stream isolation (distinct Tor circuit per relay session) · #50 pre-Tor bridge fetch fronted in censored modes · #51 duress-copy accuracy · #52/#56 credential-save bound to app-verified host + autofill bare-TLD guard · #53 enrollment jitter CSPRNG · #54 release `drop_console` · #55 cheap pubkey check before Schnorr verify · #58 cookie `Secure` (proxy-aware) · #59 session TTL + logout · #60/#62 CSP + security headers · #61 generic error responses · #67 Safe-Browsing fails **closed** (no clearnet fallback) · #68 API key URL-encoded · #69 relay diagnostics coarsened (no per-event id/size; DM excluded) · #70 pprof endpoint tokened · #71 issuer-key modulus/exponent validation · #72 channel-create governance extended to NIP-28/53 · #74 negentropy scan cap · #76/#77 community/join-code size + key validation · #78 constant-time password compare.

---

## DEFERRED (owner's call — test build, handle later)

Committed secrets & binaries (**#2** root pw, **#5/#6** organizer key, **#44** prebuilt relay binaries, **#75** SSH pw in deploy script) — these are **already compromised** (in git history); when the community goes live they must be **rotated + purged from history**, not just deleted. Key-material hardening: **#30** at-rest encryption / non-extractable import (import is infeasible — blindrsa-ts needs an extractable signing key), **#63** RSA-2048→larger issuer key, **#64/#65** content-epoch-key custody/retention.

## EXCLUDED (owned by the parallel "fresh-eyes" chat)

**#46** blind-wallet load-mutate-save race (= their B2). The two SQL/moderation-finder items that surfaced — relay-wire `Event` cast without validation / no ingest try/catch (= their **B1**), and unguarded `JSON.parse` of persisted rows (= their **B16**) — were also handed off to that chat. (Recommended addition for them: also bound incoming event content-length + tag-count at that same trust boundary.)

## Best-practices gaps addressed (systemic)

Constant-time secret comparison; fail-closed defaults (Safe-Browsing, blind-signing oracle, diagnostics); slow KDF + lockout for PINs; CSPRNG for all anonymity jitter/nonces; request size/rate caps at every network entry; monotonicity/replay guards on signed config; security headers/CSP; domain separation for signed tokens; input validation at trust boundaries.

## Remaining follow-ups (wave-2)

- **#1** flag flip after on-device validation of the isolated publish circuit; stronger cover = real-member decoy pool + cross-restart pool persistence.
- **#3/#4/#29** the coordinated domain-separation rollout above (incl. the client per-purpose blinding wiring).
- **#7** two-key split (background-usable vs auth-bound key).
- On-device smoke tests: WebView still loads over Tor after the loopback-bypass removal; blind posts deliver with the publish-circuit flag on.
