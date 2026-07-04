# Token System — Draw Reliability + Anti-Spam Hardening — HANDOFF

**Date:** 2026-07-04 · **Branch merged to `master` @ `75aaeac` (pushed origin).**
Prior commits on the arc: `ed8e42a` (client+organizer draw reliability), `ec382cc` (relay hardening).

This session made STIQ's blind-token anti-spam system **reliable for real users** and **actually
spammer-heavy + organizer-controlled**, then verified it end-to-end on device. One large piece —
**epoch-bound token expiry (per-epoch signing keys)** — is designed but deliberately **deferred**;
its full spec is in §5, which is the main thing a follow-up session should read.

---

## 0. STATUS AT A GLANCE

| Piece | State |
|---|---|
| Reliable token draw (client retry + organizer idempotency/epoch) | ✅ merged, **organizer DEPLOYED**, **APK on-device VERIFIED** |
| Relay: bound-npub bypass closed (`blind_required` flag) | ✅ merged + **DEPLOYED DARK** (flag absent = off) |
| Relay: non-zero default rate limits | ✅ merged + deployed (overridden by organizer's published `stiq:limits`) |
| Relay: spent-set → own badger DB | ✅ merged + deployed + **live-verified** (a real post spent through it) |
| **Flip `blind_required: true`** (activate the bypass fix) | ⏳ **PENDING — your call** (safe now; see §4) |
| **Item 4: epoch-bound token expiry / per-epoch keys** | ⏳ **DEFERRED — designed, not built** (see §5) |
| **Draw-brick guard** (`TOKENS_PER_EPOCH < DRAW_BATCH`) | ✅ **built + verified 2026-07-04** (client self-heals on organizer `cap`; NOT yet deployed — see §4b) |
| Merge branch → master | ✅ done + pushed |

Nothing here is on a feature flag that's ON except what was already on. Both `blind_required` and
`bytes_per_token` default 0/false = byte-identical behaviour until deliberately flipped.

---

## 1. WHAT SHIPPED — Draw reliability (the original bug)

**Symptom:** on-device "the organizer did not respond in time", wallet stuck at 0, can't post.

**Root cause (NOT the mint):** the organizer mints fine (proven via `journalctl -u stiq-organizer`
→ `drew N tokens`). The failure was the **client** draw: a single one-shot round-trip over a
freshly-built Tor circuit at the laggy post-connect moment, **no retry**. Worse, each attempt used
fresh keys, so a **lost 9025 response** (organizer signed, reply didn't get back over Tor) was
**unrecoverable AND still burned the per-epoch quota** (the organizer counts issuance, not delivery).

**Fix — client `client/src/blind/drawExchange.ts`:** build **one** signed request + **one** reply
key, then **retry across fresh sockets** (default 4 attempts / 45s each / 3s backoff; on-demand path
uses `{attempts:2, timeoutMs:22_000}` so a post never hangs). Two recoveries, both leaning on the
fact that **kinds 9024/9025 are *stored* relay events**:
- lost RESPONSE → re-subscribe with the same `replyPubkey`; the relay **replays the stored 9025**
  (VERIFIED live on the relay).
- lost REQUEST → resend the same event; the organizer **dedupes by event id** → quota charged once.

`runTokenDraw` now takes a `connect: () => RelaySocket` factory (was a pre-opened socket).
`AppRuntime.drawTokens(connect, count, {attempts,timeoutMs})`. `App.tsx` adds a **background
self-reschedule** (`maybeDrawTokens`, up to 5×/30s until wallet ≥ watermark 40) and snapshots the
relay URL so a mid-draw community switch can't misroute retries. `DRAW_BATCH=100` (was 20 — this is
the on-device tell that new code is running: organizer logs `drew 100`).

**Fix — organizer `issuer/organizer-server.mjs` `drawTokensForMember`:**
- **Server-side epoch:** derive `epoch = floor(Date.now()/1000/86400)`; **IGNORE the client-supplied
  epoch**. (Before, a client-named epoch could mint `N × TOKENS_PER_EPOCH` from ONE credential by
  looping epoch=1,2,3…; reproduced 400 vs a 100 cap. This closes it.)
- **Idempotency:** key by `sha256(JSON.stringify(blinded))` (unambiguous, not a delimiter join) +
  validate every blinded token is clean base64 (`BASE64_RE`). A repeat re-signs (RSA blindSign is
  deterministic → identical tokens) but charges quota once. State is `{used, seen[]}` with legacy
  numeric migration + stale-epoch prune.

**Verify:** `client` tsc0 / jest (`drawExchange.test.ts` incl. lost-response-recovery);
`issuer/draw_idempotency_test.mjs` (determinism + accounting + collision-safety — needs the
gitignored issuer keys, run from a checkout that has them, like `roundtrip_test.mjs`).

---

## 2. WHAT SHIPPED — Relay anti-spam hardening (3 items, all ship DARK)

Motivated by an 11-agent audit that found **spammer-heavy = BROKEN** and **organizer-controlled =
PARTIAL** from pre-existing holes. A 4-agent blueprint sequenced the fix.

**(1) Bound-npub bypass closed.** `relay/internal/policy/membership.go`: added `blindContentKinds`
= {1,7,1111,1018,1068,1222,1244,30023} and a `blindRequired` flag (config `blind_required`,
hot-reloadable via SIGHUP `Reloader.Apply`). When set, those content kinds MUST ride the token path;
a bound npub can no longer post them tokenless (which re-linked authors + skipped the anti-spam
budget). **Deliberately EXCLUDES 42/1311 (channels/live-chat) and all 9xxx group kinds** — those are
bound-npub-signed on purpose and role-gated by GroupGuard; requiring a token there would break them.
Tests: `internal/policy/membership_gate_test.go`.

**(2) Non-zero default rate limits.** `internal/policy/organizer.go`: `DefaultLimits` seeded in
`NewConfigHolder` (posts 20/100/300, comments 100/500/1500, channel 50/250/750, dm 60/min, exempt
mods). A published `stiq:limits` still fully overrides (explicit 0 = unlimited preserved). NOTE:
**blind posts skip the limiter entirely** (`ratelimit.isBlindPost`) — their budget is
`TOKENS_PER_EPOCH`, not these windows. So the dashboard's per-user rate panel is inert for blind
posts (document that).

**(3) Spent-set → own badger DB.** `internal/membership/spentset_badger.go` (new): a dedicated
badger DB at `<DataDir>/spent`, key `spent:<tokenID>` → 8-byte epoch value, atomic compare-and-set
via `db.Update` + bounded `ErrConflict` retry, `SpendAll` all-or-nothing in one txn, per-entry
`WithTTL`. `MemStore` gained an **optional** `spentDB *badgerSpentSet` — nil ⇒ the legacy inline-map
+ JSON path is **byte-identical** (all old tests pass); non-nil ⇒ badger is authoritative and
`save()` stops writing the spent array (kills the O(n) full-file rewrite per post). Wired in
`relay.go` via `LoadMemStoreWithBadgerSpent(jsonPath, spentDir)` only when DataDir+MembershipFile
both set; `closeFn` chains `ms.Close()`. Legacy `membership.json` spent blob imported on load.
**TTL PRUNING IS OFF** (`postingTTL()` returns 0): pruning a spent-record while its token can still
be presented would re-open a double-spend — it stays permanent until tokens provably expire (§5).
Binding-credential tokens are ALWAYS permanent. Tests: `spentset_badger_test.go` +
`relayapp/blindpost_integration_test.go::TestRelayBadgerSpentSetSurvivesRestart`.

**Verify:** `go vet ./...` + `go test ./...` green (see §6 for build env).

---

## 3. ON-DEVICE VERIFICATION (already done — for reference)

Device `R5CW41A60JP`. Proof the new code ran: organizer logged **`drew 100 tokens for epoch 20638`**
(old batch=20 → definitive). A fresh blind post ("optverify527", #general) → green **"Posted — live
in the community feed"** (token spent through the new relay badger spent-set). A previously-`failed`
queued post auto-recovered once the wallet refilled + Tor connected.

**GOTCHA that cost time (READ THIS):** the app first ran STALE code (`drew 20`). Host **Metro on
:8081 was serving the MAIN-checkout (master) bundle to the debug APK over the LAN** — even though
`adb reverse` was empty. Had to **kill Metro** so the app fell back to its EMBEDDED (worktree)
bundle. Before any on-device test: **ensure Metro (:8081) is dead AND `adb reverse --list` is empty**,
or you're testing the wrong bundle. Also: `console.log` does NOT reach `logcat` in this build — use
organizer `journalctl` / screenshots to verify, not JS logs.

---

## 4. NEXT: flip `blind_required` (activates the bypass fix — safe now)

The bound-npub bypass fix ships dark. To activate it in prod:
1. Edit `/etc/stiq-relay/config.json` on the server → add `"blind_required": true`.
2. `systemctl reload stiq-relay` (SIGHUP; `Reloader.Apply` picks it up) OR `systemctl restart`.

**Safe now** because the current client already blind-posts every content kind (verified — a real
post went out blind). Cautious order is to do this *after* confirming the new APK is broadly rolled
out. Once on: a patched/old client trying to post token-free content is rejected with
`"blocked: this community requires a posting token for this content"`. Channels/groups/DMs/config
unaffected.

---

## 4b. DONE — draw-brick guard (`TOKENS_PER_EPOCH < DRAW_BATCH`)

**The one genuine current functional gap, now closed.** Before: the dashboard Tokens panel lets an
operator set the per-epoch quota to any value ≥ 1 (`organizer-server.mjs` `/api/token-policy`), while
the client always requests `DRAW_BATCH=100`. If the quota dropped below 100, `drawTokensForMember`
hard-rejected the batch and the client treated that organizer error as **fatal (no retry)** — so every
member's wallet stopped filling and **nobody could post**. Easy for a normal operator to trigger.

**Fix (client + organizer only — the relay just forwards 9024/9025, untouched):**
- **Organizer** `issuer/organizer-server.mjs` `drawTokensForMember`: both over-quota rejections now
  carry a machine-readable **`cap`** = how many tokens this credential may still draw right now
  (`TOKENS_PER_EPOCH` on the absolute pre-check; `max(0, TOKENS_PER_EPOCH - state.used)` on the
  per-epoch used-check). Additive — old clients ignore the field and see only the error, exactly as
  before. Also moved the length cap ahead of the per-entry base64 scan to bound work.
- **Client** `client/src/blind/drawExchange.ts` `runTokenDraw`: on a `cap` response it re-blinds a
  batch capped to the allowance and retries (bounded — each shrink is strict, `MAX_CAP_ADJUSTMENTS=3`,
  so a legacy/misbehaving organizer can't spin it). `cap ≤ 0` (allowance spent) resolves to an empty
  draw — a valid result, **not** an error the caller surfaces or endlessly retries. `capFromResponse`
  also parses the legacy `draw at most N`/`(N/epoch)` error text, so an updated client self-heals even
  against an **un-updated** organizer — and because a fresh low-quota epoch hits the `at most N`
  pre-check, a **client-only** update already fixes the main brick.

**Verified:** client `tsc` 0, `jest` **1160** (+4 new cap cases in `drawExchange.test.ts`: cap<count
re-draws & succeeds, cap 0 → empty ok, legacy-message fallback, non-cap error still fatal), lint 0
errors; `issuer/draw_idempotency_test.mjs` accounting mirror extended to assert `cap` (and it now
skips the private-key determinism check when `issuer_private.pem` is absent, so the pure invariants
run in a worktree); `node --check organizer-server.mjs` clean. Only 4 files touched:
`drawExchange.ts`, `drawExchange.test.ts`, `organizer-server.mjs`, `draw_idempotency_test.mjs`.

**SHIPPED 2026-07-04** (commit `279a51f`, merged to master + pushed, ff `75aaeac..279a51f`):
1. **Organizer — DEPLOYED.** `scp`'d `organizer-server.mjs` to `/opt/stiq-organizer/issuer/` +
   `systemctl restart stiq-organizer` → `active`, NRestarts=0, clean startup
   (`running at http://127.0.0.1:7799` + `mailbox connected to relay`). Backup:
   `organizer-server.mjs.bak-20260704-175744`. (GOTCHA re-confirmed: `node --check` rejects a `.new`
   extension — validate the deployed `.mjs`, which parsed clean.)
2. **Client APK — BUILT, NOT installed.** `npm run verify-deps` ✓, `assembleDebug` BUILD SUCCESSFUL
   (`app-debug.apk`, 279M). **Not installed / not on-device-verified — no device was connected**
   (`adb devices` empty). To finish: `adb install -r app-debug.apk`; kill Metro + clear `adb reverse`
   before any on-device test (§3). Client-only already fixes the main brick, so the deployed organizer
   + a fresh APK install is the complete rollout.

Lowering the quota is now a **valid** configuration (members simply draw fewer tokens), so no
dashboard warning is needed. (One residual quirk, non-blocking: a quota set below the client's
`WALLET_LOW_WATERMARK=40` makes the background top-up reschedule up to 5×/connect drawing 0 — bounded,
harmless; could be silenced later by threading a "quota reached" signal up to `App.tsx maybeDrawTokens`.)

---

## 5. DEFERRED — Item 4: epoch-bound token EXPIRY (per-epoch signing keys)

**This is the big remaining piece and the reason the badger TTL is off.** Read this before starting.

**Why it's needed:** the badger spent-set can't be safely PRUNED until tokens actually expire — else
a hoarded token becomes replayable once its spent-record TTLs away. And "bind token validity to a
server-verified epoch" is impossible with plain blind signatures (the organizer can't see/bind the
message). **The KEY is the only time handle → per-epoch organizer signing keys.**

**Design (cross-surface, phased clients-first like `bytes_per_token`):**
- **Organizer** rotates the POSTING-token RSA keypair per multi-day window (e.g. 7-day), derived
  deterministically from a persisted master secret so redeploy doesn't orphan wallets. Publishes the
  recent public keys as a kind-30078 doc `d=stiq:issuer-keys` (content `{keys:[{ep,k}], win}`).
  **Keep ENROLLMENT credentials on the STABLE join-code `ik` key — they must NOT expire mid-membership;
  only POSTING tokens rotate.** This cleanly separates the two artifacts that today share one key.
- **Client** learns keys from the `stiq:issuer-keys` doc, draws against the CURRENT key, tags each
  post `['stiq_epoch', keyEpoch]`, prunes wallet tokens whose keyEpoch left the window and redraws.
  (`wallet.ts` StoredToken already carries an epoch field.)
- **Relay** reads `stiq_epoch`, verifies against ONLY that epoch's key, rejects out-of-window epochs,
  and prunes spent-records + old keys in lockstep. `config.go IssuerPublicKeys` → map keyEpoch→keys
  (hot-reloadable; can be driven by the 30078 doc, but consider requiring the keys in config.json too
  for defense-in-depth so a hijacked organizer 30078 can't silently swap keys). Flipping this on sets
  `MemStore.postingTTL()` > 0.

**Phases:** (0) done — badger spent-set + bound-npub fix, single fixed key still. (1) organizer
publishes keys with the current key as ep=0 + infinite window, relay reads `stiq_epoch` (absent =
ep0), nothing expires yet — fully back-compat. (2) after app rollout, rotate + narrow the window;
relay rejects out-of-window + prunes. Un-upgraded clients' tokens expire like the `bytes_per_token`
migration.

**Risks to respect (from the design review):** never rotate the ENROLLMENT credential key
(locks members out); multi-day window + grace so an offline phone isn't stranded (hard product
constraint: "never block a well-meaning user"); require the `stiq_epoch` tag before narrowing the
window (else O(keys) trial-verify per post = DoS amplifier); prune + key-drop must be atomic/consistent
or a just-pruned token races a replay. Sequence vs `bytes_per_token` (both reject un-upgraded clients).

**Related deferred polish (lower priority):** wire the client to read `bytes_per_token` off the relay
NIP-11 (currently unwired, stays 0 — a prereq for the deferred weight-pricing migration, not a current
break: `bytes_per_token` isn't dashboard-exposed, so a normal operator can't turn it on);
~~guard against setting `TOKENS_PER_EPOCH` below the client's `DRAW_BATCH=100` (bricks draws)~~ **DONE
2026-07-04 — see §4b**; make the mailbox re-emit a stored 9025 for an already-seen draw id
(belt-and-suspenders for lost-response recovery — the primary recovery, relay-replay of the stored
9025, already works, so this only helps the narrow "9025 never reached the relay" case);
`ENROLL_POW_DIFFICULTY=12` is hardcoded in `client/src/config.ts` (not organizer-controlled).

---

## 6. INFRA / HOW TO BUILD & DEPLOY

**Server:** `ssh -i ~/.ssh/id_stiq root@43.98.175.213` (NOT stiq@; password auth refused).

**Relay:** binary `/usr/local/bin/stiq-relay`, config `/etc/stiq-relay/config.json`
(`STIQ_RELAY_CONFIG`), workdir/data `/var/lib/stiq-relay` (`data/` = badger events + `data/spent/` =
badger spent-set; `membership.json` = bound/boundAt). systemd `stiq-relay`. Onion is `tor@default`
(restarting the binary does NOT touch the onion). Current config has NO `blind_required`/`bytes_per_token`
(dark), `pow_difficulty:20`, `enroll_pow:12`.
- **Build (cross-compile):** `export PATH=$PATH:/d/tools/go/bin; export TMPDIR=/d/tmp TMP=/d/tmp TEMP=/d/tmp`
  then `CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags="-s -w" -o stiq-relay .`
  (pure Go, no CGO; badger is pure Go). C: fills up → TMP must be on D:.
- **Deploy:** back up binary + membership.json (`*.bak-<stamp>`), `systemctl stop stiq-relay`, replace
  binary, `chmod +x`, `systemctl start`, verify `systemctl show ... ActiveState NRestarts` + serves
  NIP-11 (`curl -s -H 'Accept: application/nostr+json' http://127.0.0.1:3334/`). Backups from this
  session: `/usr/local/bin/stiq-relay.bak-20260704-091008`, `membership.json.bak-20260704-091008`.

**Organizer:** systemd `stiq-organizer` at `/opt/stiq-organizer/issuer` (Node 20). Deploy =
`scp issuer/organizer-server.mjs` there + `systemctl restart stiq-organizer`. Backup this session:
`organizer-server.mjs.bak-20260704-090756`. GOTCHA: `node --check file.new` fails on non-`.mjs`
extensions (cosmetic); check the deployed `.mjs`.

**Client APK:** `cd client && npm run verify-deps` (HARD GATE — @noble/hashes trap), then
`export JAVA_HOME="/c/Program Files/Android/Android Studio/jbr"; cd client/android; ./gradlew
assembleDebug`. Worktree needs `local.properties` (`sdk.dir=D\:\\Programs`) + node_modules junctioned
from main checkout. Output `app/build/outputs/apk/debug/app-debug.apk`; `adb install -r`. **adb at
`/d/Android/platform-tools`.** Kill Metro + clear `adb reverse` first (§3).

---

## 7. KEY MEMORY POINTERS
`~/.claude/projects/D--stiq/memory/`: `stiq-token-mint-draw-reliability.md`,
`stiq-relay-antispam-hardening.md`, `stiq-weight-priced-tokens.md` (flip-on prereq list; #1 badger
spent-set + #3 bound-npub downgrade now ✓), `stiq-relay-go-build-env.md`, `stiq-server-ssh-access.md`.
