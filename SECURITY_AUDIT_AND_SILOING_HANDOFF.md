# STIQ Security Audit + Domain-Separation Rollout + Per-Account Siloing — HANDOFF (2026-07-08)

**Status:** MERGED to `master` at **`e7265c9`** (fast-forward; NOT pushed to origin). Companion doc:
`SECURITY_AUDIT_2026-07-08.md` (the full findings report).

This handoff covers three linked pieces of work and what remains:
1. A 17-lens security audit (79 findings) with fixes.
2. The token **domain-separation rollout** — the fix for the one CRITICAL finding — **deployed LIVE**.
3. **Complete per-account siloing** of client state.

---

## 0. TL;DR — where things are

- **Audit fixes:** implemented, adversarially reviewed, verified. On `master`.
- **Token-minting exploit (#3/#4/#29):** **CLOSED and deployed live** on the server (43.98.175.213).
  Organizer signs posting tokens under **K_post**, read tokens under **K_read**, credentials under
  **K_enroll**; relay verifies each against its own key. Proven live: a drawn posting token can no
  longer be replayed as a membership credential.
- **Per-account siloing:** implemented + migrated. On `master`.
- **PARKED (owner's call, resume later):** on-device validation **2a** (isolated publish circuit) and
  **2b** (WebView loopback), and one live functional post from the phone under K_post.
- **Git note:** at merge time `D:\stiq` had another session's uncommitted onboarding/Tor WIP — it was
  **preserved in `git stash@{0}`** (+ a `.patch` backup) before the fast-forward. That session recovers
  with `git stash pop` (expect conflicts on the ~6 files both changed).

---

## 1. Security audit (SECURITY_AUDIT_2026-07-08.md)

17 finder lenses × client/relay/organizer → 79 findings (6 critical / 11 high / 27 medium / 31 low / 4
info). Fixes implemented by delegated agents, then an adversarial review pass caught **3 real
regressions** (channel-delete broken by an over-broad kind-5 reject; duress-PIN blocked by the new
lockout; future-dated blind timestamps) which a fix-wave corrected.

**Commits on master:**
- `50bec09` — 17-lens audit fixes (client/relay/organizer).
- `51649b9` — token domain-separation **client** wiring + enable `ISOLATE_BLIND_PUBLISH_CIRCUIT`.
- `8d67a95` — complete per-account siloing.
- `e7265c9` — merge of master's gradient-picker fix (`9090aea`).

**Deferred by owner (test build):** committed secrets + rotation, RSA-2048 issuer key size, content-
epoch key custody. **Excluded** (owned by the parallel fresh-eyes branch): wallet load-mutate-save race
(B2), relay-wire validation (B1/B16), unbounded Sets (B18).

Verification: client `tsc` clean; jest **1,314** green; relay `go test ./...` all ok; issuer invariant
tests prove domain-sep + draw-lock + CSRF. (`webcryptoShim.test.ts` and `App.test.tsx` occasionally
time out under full-suite parallel load — flakes; both pass in isolation.)

---

## 2. Token domain-separation rollout — DEPLOYED LIVE

### The problem (#3/#4/#29, CRITICAL)
One blind-RSA issuer key signed enrollment credentials AND posting tokens AND read tokens. Because blind
signatures hide the token from the signer, the organizer could not tell a drawn posting token apart from
an enrollment credential → **a drawn posting token could be replayed as a credential to mint unbounded
tokens.** No organizer-only fix exists; the only fix is **distinct keys per purpose.**

### The scheme (3 keys)
- **K_enroll** = the existing issuer key. Signs the membership credential. Unchanged.
- **K_post** = new key. Signs per-post anti-spam tokens.
- **K_read** = new key. Signs read-unlock tokens.

The client blinds each purpose under the matching key; the relay verifies posting tokens ONLY against
K_post and membership bindings ONLY against K_enroll. Cross-use fails.

### What's wired
- **Organizer** (`issuer/organizer-server.mjs`): flag `STIQ_TOKEN_DOMAIN_SEP=1` mints
  `post_token_key_private.pem` + `read_token_key_private.pem` on boot (gitignored — see
  `issuer/.gitignore`), signs per-purpose (`postKey`/`readKey`, draw handler branches on
  `payload.purpose`), exposes pubkeys at `GET /api/token-keys` (auth-gated) and adds `pk`/`rk` to the
  join code (`buildJoinCode`, ~line 239).
- **Relay** (`relay/internal/config/config.go`, `policy/membership.go`): config fields
  `posting_issuer_public_keys` (K_post; `handleBlindPost` uses `postingKeys()`, falls back to
  `issuer_public_keys` when empty) and `binding_issuer_public_keys` (K_enroll; kind-9011 binding).
- **Client** (`client/src/onboarding/{join,community}.ts`, `blind/drawExchange.ts`, `app/AppRuntime.ts`):
  parses `pk`/`rk` onto the `Community` (`postIssuerPublicKey`/`readIssuerPublicKey`); `drawExchange`
  blinds posting tokens under K_post, read tokens under K_read (`purpose:'read'`), credential stays
  K_enroll. Byte-identical fallback to the single key when `pk`/`rk` absent.

### Live deployment (server `43.98.175.213`, ssh `~/.ssh/id_stiq`)
- Organizer: `/opt/stiq-organizer/issuer`, systemd `stiq-organizer`, env in
  `dashboard_auth/env` — **`STIQ_TOKEN_DOMAIN_SEP=1` is set**. Keys minted.
- Relay: binary `/usr/local/bin/stiq-relay` (rebuilt from this branch), config `/etc/stiq-relay/config.json`
  now has `posting_issuer_public_keys=[K_post PEM]` and `binding_issuer_public_keys=[K_enroll PEM]`.
- **Encoding gotcha:** the relay parses **PEM** (`ParseIssuerKeys` → `pem.Decode`), the organizer/client
  use **base64-SPKI**. Convert K_post for the relay with:
  `openssl rsa -in /opt/stiq-organizer/issuer/post_token_key_private.pem -pubout -outform PEM`.
- **Relay boot gotcha (#70 fix):** the new binary REFUSES to start the diagnostics endpoint
  (`STIQ_RELAY_DIAGNOSTICS_ADDR=127.0.0.1:6060` in the systemd drop-in) without a token. A token was
  added to `/etc/systemd/system/stiq-relay.service.d/diagnostics.conf`
  (`STIQ_RELAY_DIAGNOSTICS_TOKEN=…`, also saved to `/root/stiq_diag_token.txt`).
- Backups taken before deploy (timestamp `1783471893`): `issuer.bak.*`, `stiq-relay.bak.*`,
  `config.json.bak.*` / `config.json.cutover.bak.*`.

### Verified LIVE (with the deployed keys)
```
posting token → verify as POSTING (K_post):        true
posting token → REPLAY as CREDENTIAL (K_enroll):   FALSE   ← exploit blocked
credential    → verify as CREDENTIAL (K_enroll):    true
credential    → MISUSE as POSTING (K_post):         FALSE
posting token → MISUSE as READ (K_read):            FALSE
```
Offline equivalent: `issuer/token_domain_sep_test.mjs`.

### Cutover behaviour to know
After the flip the relay rejects old **K_enroll** posting tokens (`reason="blocked: invalid blind-post
token"`). A member must **re-join with a fresh join code carrying pk/rk** (organizer logs
`signed enrollment for invite …`) so the client blinds new tokens under K_post. **Members re-join via a
JOIN code** (`stiq:join:1:…`), not the older positional `stiq:community:` code (that format has no
pk/rk).

---

## 3. Per-account siloing (commit `8d67a95`)

**`slotId` (one identity slot) is the universal account key.** Switching community OR account is a
complete swap with no cross-account bleed; supports multiple accounts per community.

- **Re-keyed per-slot** (were per-cid or global): blind-token wallet, outbox (was republishing another
  account's signed sends), joined-groups, encrypted-spaces set, private-space E2E keys (were global),
  picture-allowance spend (was global), content-epoch key storage.
- **In-memory leak fixes:** community-config carry-over on switch (`loadActiveCommunityPolicy` now resets
  tagPolicy/labels/postRules/reasons/ranking before applying); removed the dead global community-key mirror.
- **Multi-account:** per-community last-active-slot index (`resolveSlotForCid`) replaces the first-match
  `slots.find(by relayUrl)`; enrollment is additive; `removeCommunity` iterates all cid slots (shared
  `wipePerSlotState`) so siblings aren't orphaned.
- **Kept per-community (relay-public cache, documented):** the event store DB + name/gradient phonebooks.
  *If stricter isolation is wanted later, key these per-slot too — the one dial-up option.*
- **Migration** `migrateCidToSlot` (`client/src/app/migration.ts`, flag `stiq.migrated.slot.v2`) moves
  existing per-cid/global state into the active slot's namespace. Copy-not-move; no data loss.

### Blind-wallet self-heal (commit `8d67a95`, in `client/src/blind/wallet.ts`)
Surfaced during the cutover: the wallet pooled stale tokens across an issuer-key rotation / re-enroll →
FIFO-spent invalid tokens → relay rejects → **self-inflicted permanent posting-DoS** (no auto-redraw
since the wallet wasn't empty). Fix: the wallet is stamped with the **posting-issuer-key fingerprint**
(`walletKeyFingerprint`); on load, if the key changed (or no stamp), it **discards the stale tokens and
redraws under the current key**. Also clears on re-enroll. **This self-heals an already-installed phone
on the next launch after reinstall** (no stamp → discard → redraw under K_post).

---

## 4. PARKED — on-device validation (resume when ready)

The two pieces below are **built and committed** but can only be *proven* on a real device over Tor.
The APK is built: `client/android/app/build/outputs/apk/debug/app-arm64-v8a-debug.apk`. Device is the
Samsung `R5CW41A60JP` (adb at `D:\Programs\platform-tools\adb.exe`). This is a **debug** build — if the
Metro red-box appears, tap DISMISS; a Metro server + `adb reverse tcp:8081 tcp:8081` were started as a
safety net.

### 2a — Isolated publish circuit (#1, full deanonymization closure)
`ISOLATE_BLIND_PUBLISH_CIRCUIT = true` is already set (`client/src/nostr/torSocket.ts:53`). Steps:
1. Reinstall the APK (`adb install -r …app-arm64-v8a-debug.apk`) — the stale wallet self-heals.
2. Connect over Tor, publish a blind post → confirm it **delivers** (relay echoes it back on the feed;
   send indicator turns green) and latency is acceptable (a fresh circuit per post is slower).
3. Recovery test: publish during a brief Tor hiccup → the post should queue as "sending" and auto-resend
   on reconnect, **never** fall back onto the identity circuit.
4. Reliable → keep the const `true`. Flaky → set `false` and add the periodic-retry the agent flagged.

Server-side confirmation of a successful post: `journalctl -u stiq-relay | grep event_diag` should show
the kind-1 **accepted** (not `decision=rejected gate=membership`).

### 2b — WebView loopback bypass (#24)
`StiqWebProxyModule.kt` added `removeImplicitRules()` so in-page loopback fetches route through Tor.
1. In-app browser → a normal `.onion`/clearnet page → confirm it **still loads over Tor**.
2. Browse to `http://127.0.0.1:<a local port>` (or a page that fetches it) → it must now **fail**
   (Tor refuses loopback), closing the in-page port-scan vector.

### Step-6 "confirm live too"
The exploit closure is proven cryptographically with the live keys (§2). The remaining live check is
simply: after 2a's reinstall+re-draw, the phone posts successfully under **K_post** (relay accepts),
and an attempt to reuse a drawn token as a credential is rejected (already true by config).

---

## 5. Git state + how to finish the merge cleanly

- `master` = `e7265c9` (fast-forwarded; **NOT pushed**). Contains everything above.
- **Other session's WIP** (onboarding/Tor, 9 files) is in `D:\stiq` **`git stash@{0}`** (message
  "OTHER-SESSION WIP … recover: git stash pop") + a `.patch` backup in the session scratchpad. Their
  untracked files (`.codex/`, `AGENTS.md`, onboarding APKs, build dirs) were left untouched. To recover:
  `git -C /d/stiq stash pop` (expect conflicts on `torSocket.ts`, `App.tsx`, `exchange.ts`,
  `StiqSocketModule.kt`, `organizer-server.mjs`, `exchange.test.ts` — resolve normally; nothing lost).
- If this handoff file is committed, `master` will need a trivial re-fast-forward (`D:\stiq` is clean on
  master now, so it's conflict-free).

## 6. Key references
- Report: `SECURITY_AUDIT_2026-07-08.md` · Server: `root@43.98.175.213` key `~/.ssh/id_stiq`
- Organizer: `/opt/stiq-organizer/issuer` (systemd `stiq-organizer`, env `dashboard_auth/env`)
- Relay: `/usr/local/bin/stiq-relay`, config `/etc/stiq-relay/config.json` (systemd `stiq-relay`)
- Flags: organizer `STIQ_TOKEN_DOMAIN_SEP`; client `ISOLATE_BLIND_PUBLISH_CIRCUIT` (torSocket.ts:53)
- Relay Go build: `D:\tools\go\bin\go.exe`, cross-compile `GOOS=linux GOARCH=amd64 CGO_ENABLED=0`
  (set `TMP/TEMP/GOTMPDIR=D:/tmp`); APK: `client/android` → `gradlew assembleDebug` (JDK-17 JBR).
