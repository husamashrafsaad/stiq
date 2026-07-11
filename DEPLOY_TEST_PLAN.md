# STIQ Deploy + Test Plan — relay · organizer dashboard · client

**Purpose.** A hands-on, grounded plan to deploy the 12-item ship-dark program (branch
`claude/stiq-implementation-plan-20acdb`) and test it end-to-end across the three surfaces, in the
right order. Every command, flag, and pass signal below is verified against the actual tree.

**How we split the work when you wire me in:**
- **I drive server-side** — SSH → deploy relay + dashboard, `go test`, NIP-11 curls over torsocks, tail
  logs, mint invites/join codes, `nak`/`websocat` OK-frame reads, build the client APKs.
- **You drive the phone** — flash the APK, tap through onboarding/compose/DM, toggle networks.
- **Together** — I build + hand you an APK, you install + act, I read `adb logcat` (if adb reaches me)
  or you paste the greps.

> **Two hard ground-truths that shape everything:**
> 1. **The relay is zero-logging** (`StandardOutput/Error=null`). Reject codes are NOT in `journalctl` —
>    they ride the **WebSocket `OK` frame** (`[code] prose`) or surface in the client. Read them with
>    `nak`/`websocat` on loopback, or in the app.
> 2. **The field debug APK is `--dev false`** (`bundleInDebug=true`), so `__DEV__` is **false** on-device
>    and `src/util/log.ts` (`log.info/warn/error`) is **silent** in logcat. Only survivors: the one raw
>    `console.log` `[T4-METRIC]` (gated on `T4_METRIC`) and native `android.util.Log` tags `StiqTor`/
>    `StiqArti`. Most JS-side features (T2 phase text, T10, T12 calm copy, T16) are observed via **UI +
>    jest + relay-side signals**, not JS logcat.

---

## 0. Decisions I need from you before we start

| # | Decision | Why it matters | Default if unsure |
|---|---|---|---|
| D0 | **Deploy the unmerged branch** `claude/stiq-implementation-plan-20acdb` on the server, or merge to master first? | The 12-item program (and my fix 92511fa) is NOT on master. Deploying master ships none of it. | Check out the branch on the server (don't merge yet) |
| D1 | **Prod relay or a scratch box?** | Flipping `PUSH_WATCHER` / `STIQ_PUBLISH_BRIDGES` / `STIQ_ARCHIVE_EXPORT` / `blind_required` alters the live community. | Baseline (relay v3 + PoW) on prod; the riskier dark gates on a scratch box if you have one |
| D2 | **Second Nostr account + device** (or a Tor-routed desktop nostr tool)? | Required to observe: T1 wake, T12 `rate_limited_dm`, core-loop DM, and all dashboard→client propagation (org publishes, a member consumes). One phone can't originate+receive. | Relay/dashboard-side confirmation only for those; defer the on-device legs |
| D3 | **Censored / moat-blocked network** (or inbound-filtering VPN)? | Needed to prove T2 escalation past the direct rung and T14 seeded-WebTunnel-without-moat. | Fall back to jest + logcat seeded-first ordering |
| D4 | **Which dark gates to flip this pass?** `PUSH_WATCHER` (T1 ntfy+watcher), `STIQ_PUBLISH_BRIDGES` (T14 30078 rail), `STIQ_ARCHIVE_EXPORT` (T16 export), `blind_required`/`holder_proof_required` (leave dark, verify advertised only) | Each widens surface / can brick posting if flipped before clients are ready. | PoW baseline only; add `PUSH_WATCHER` if testing T1; leave the rest dark |
| D5 | **Does the server's tor have the equix PoW module?** (`tor --list-modules` → `pow: yes`) | If no, `STIQ_RELAY_POW_DEFENSE` silently auto-degrades to IntroDoS-only — T5 is live vs degraded. Ties to the prior EOL-consensus outage. | I'll check first; if `no`, flag the tor upgrade |
| D6 | **Low-end phone** for the T4 dormancy before/after timing? | The resume-to-usable win must be shown on weak hardware. | You name the device |
| D7 | **T9 update repo** — is there an organizer-hosted F-Droid repo at an onion + a higher-versionCode APK signed with the pinned cert + a join code carrying `up`/`uf`/`af`? | T9 can't be tested without it. | Skip T9 unless you stand it up |
| D8 | **Observability OK?** reject codes via `nak`/`websocat` OK-frame (relay zero-logging); enable the diagnostics drop-in for the limiter snapshot; does the relay log negentropy for T10? | Determines whether some checks are live vs jest-only. | `nak` OK-frame yes; diagnostics only if we need the limiter snapshot |

---

## 1. Access & prerequisites (one-time)

- **SSH:** `ssh -i <id_stiq> root@43.98.175.213` (root@, key-only, no password — per memory).
- **Server checkout at the branch:** `cd /root/stiq && git fetch && git checkout claude/stiq-implementation-plan-20acdb && git pull --ff-only` → `git log -1` should show my commit `92511fa` on top of `41b303d`.
- **Dashboard tunnel:** `ssh -N -L 7799:127.0.0.1:7799 -L 3334:127.0.0.1:3334 -i <id_stiq> root@43.98.175.213` (leave running). 7799 = dashboard, 3334 = relay ws + NIP-11.
- **Server tools:** `python3` (JSON), `torsocks`+`tor` (onion NIP-11), and `nak` or `websocat` (OK-frame reads). `jq` optional.
- **Client build box (this machine):** node_modules junction present, `verify-deps` green, JDK17 (JBR), NDK — all confirmed this session. Build recipe in `client/CLAUDE.md`.
- **Phone:** arm64, USB-debug on, `adb devices` lists it. A **low-end** one for T4.

---

## 2. Deploy ordering (why this sequence)

```
Phase 1  Client build (v3-aware, flags DARK)  →  regression vs the CURRENT prod relay   [T12 clients-first]
Phase 2  Relay deploy   →  branch v3 (RejectCodesVersion=3) + PoW ; then PUSH_WATCHER=1 only if testing T1
Phase 3  Dashboard      →  config push, seeded-bridge POST + join-code mint, moderation roster
Phase 4  Per-flag client builds  →  T2 / T4 / T14 / T1 / T9 / T10, each flag flipped in turn
Phase 5  End-to-end     →  core loop + calm reject (post-flip) + push wake + seeded bridge together
```
**Clients-first rule:** the v3-aware client must be verified against the *still-old* prod relay (must
degrade to legacy prose, no regression) **before** the v3 relay is deployed (T12), and
`PUSH_UNIFIEDPUSH`/`PUSH_WATCHER` follow the same order (T1).

---

## 3. RELAY — deploy + tests  *(I drive)*

**Deploy**
```bash
# 1. pin the branch (see §1). Optional: pre-stage a prebuilt binary to skip the on-box go build:
#    dev box: cd relay && CGO_ENABLED=0 GOOS=linux go build -trimpath -o ../deploy/stiq-relay .
#             scp -i id_stiq deploy/stiq-relay root@43.98.175.213:/root/stiq/deploy/stiq-relay
# 2. baseline install (PoW on, push off):
cd /root/stiq && sudo COMMUNITY="<name>" ORGANIZER="<slug>" bash deploy/stiq-up.sh
#    → writes /etc/stiq-relay/config.json, restarts stiq-relay, runs enrollment smoke + tor_defense_check
# 3. (T1 only) add the push stack:
sudo PUSH_WATCHER=1 COMMUNITY="<name>" ORGANIZER="<slug>" bash deploy/stiq-up.sh
# 4. liveness + standing defense:
systemctl is-active stiq-relay tor stiq-organizer            # all "active"
bash relay/deploy/tor_defense_check.sh                        # exit 0; POW_MODULE=yes preferred
```

**Tests**

| id | what | how to observe | pass |
|---|---|---|---|
| **R1** | NIP-11 advertises `reject_codes_version=3` | `curl -s -H 'Accept: application/nostr+json' http://127.0.0.1:3334/ \| python3 -c "import json,sys;print(json.load(sys.stdin)['stiq-capabilities']['reject_codes_version'])"` → `3`; also over the onion via `torsocks curl … http://$(cat /var/lib/tor/stiq-relay/hostname)/` | prints `3`; a plain GET (no Accept header) carries NO `stiq-capabilities` (scoped splice) |
| **R2** | Machine reject codes ride the `OK` frame | un-gated trigger: send 61× kind-1059 to `ws://127.0.0.1:3334` (`nak`/`websocat`) within 60s → 61st `OK` = `[rate_limited_dm] …`. Member-scoped codes (`content_too_long`, `broadcast_only`, `tag_scope`, `token_insufficient`) need a bound member + organizer post-rules (D2 dashboard) | the bracketed code matches the violated gate. (Exhaustive vocab already proven by go tests — R6) |
| **R3** | T5 onion PoW | `tor --list-modules` → `pow: yes`; `grep HiddenServicePoWDefensesEnabled /etc/tor/torrc.d/stiq-relay.conf`; `tor_defense_check.sh` exit 0 | PoW lines present + check green. `pow: no` → soft-WARN degrade (flag the tor upgrade, D5) |
| **R4** | T1 push stack (if `PUSH_WATCHER=1`) | `systemctl is-active stiq-pushwatcher ntfy` = active,active; NIP-11 `stiq-capabilities.push` = `{watcher:<onion>:8787, ntfy:<onion>}`; `curl …:2586/v1/health`→200; watcher `/push/register` (valid v1 body)→204 | push block present only when on; both units active; register 204; **keyless** (no key material in the unit env) |
| **R5** | Mailbox/DM caps + mint→draw | `verify_enroll.mjs` (auto-run by installer) prints `unblinded credential valid: true`; flood mailbox/DM past caps → `[rate_limited_mailbox]`/`[rate_limited_dm]` | enroll works; caps return the matching code |
| **R6** | Go suite (run first, exhaustive) | `cd relay && go test ./...` | green — incl. `TestRejectCodesVersionPinnedAtThree`, `TestStiqCapabilities*`, `TestOrganizer/GroupRejectCodes`, `TestMailbox*Cap`, `TestDMGlobalCap`, pushwatcher tests |

---

## 4. ORGANIZER DASHBOARD — tests  *(I drive; propagation needs D2)*

Dashboard = `issuer/organizer-server.mjs` → `stiq-organizer.service`, loopback `:7799`. Reach it via the
§1 tunnel. Auth mode: `curl -s http://127.0.0.1:7799/api/community-code | jq .` → JSON = local-only (no
login); login HTML = onion password mode (`cat …/dashboard_auth/password.txt`, then POST `/api/login`).

| id | what | key command(s) | pass |
|---|---|---|---|
| **D1** | Dashboard up + governance API | `curl …/api/community-code`, `…/api/organizer-key` | both 200 JSON; valid `organizerNpub` (moderation trust root) |
| **D2** | Config push (labels / post-rules / reasons / tag-scopes / limits) | POST `/api/post-rules`, `/api/labels`, `/api/reasons`, `/api/tag-policy` (bodies in the workflow notes) | each `{ok:true, event:{kind:30078,…}}`; re-read the same `event.id` off the relay via `nak req -k 30078 -a <organizerHex> ws://127.0.0.1:3334`. Full loop = change visible on a **member device (D2/second account)** |
| **D3** | Moderation roster + per-mod scopes | POST `/api/moderators` → `/api/moderators/publish` → `/api/permissions` | `d=stiq:moderators` (p-tag per mod) + `d=stiq:permissions` (mod hex→scopes) on the relay; a moderator device shows exactly the granted scope buttons (needs 2–3 accounts) |
| **D4** | Seeded bridges + join-code `br` (T14) | POST `/api/bridges` (obfs4/webtunnel only) → POST `/api/join` → decode: `node -e '…JSON.parse(Buffer.from(code.replace(/^stiq:join:2:/,""),"base64url"))…'` | fresh join code carries `json.br` with the exact line AND stays `< 4096`. (30078 rail only if `STIQ_PUBLISH_BRIDGES=1`) |
| **D5** | Enrollment/draw mailbox (9020→9023 …) | `journalctl -u stiq-organizer -f \| grep -i mailbox` while a clean-install enrolls with a minted invite | enroll completes end-to-end (member gets tokens, can post); replay of the same 9020 = same credential (idempotent). Needs a real device to originate 9020 |
| **D6** | (Push — not a dashboard surface) | see R4 | — |
| **D7** | Encrypted archive export + restore (T16) | enable `STIQ_ARCHIVE_EXPORT=1` (drop-in) → `curl -H 'X-Stiq-Archive-Pass: <≥12>' …/api/archive/export -o x.stiqarch`; `xxd -l 9 x.stiqarch` = `STIQARCH1`; short pass → 400; off → 404; `cd issuer && node --test archive_test.mjs restore_roundtrip_test.mjs` | decryptable `STIQARCH1` blob; node tests green; a real restore needs a **fresh host** (`stiq-up.sh --restore`) and adopts identical keys (organizerNpub matches source), FRESH onion |

> **Dark-gate flips** (D4 decisions) use a systemd drop-in:
> `printf "[Service]\nEnvironment=STIQ_PUBLISH_BRIDGES=1\nEnvironment=STIQ_ARCHIVE_EXPORT=1\n" > /etc/systemd/system/stiq-organizer.service.d/darktest.conf && systemctl daemon-reload && systemctl restart stiq-organizer`.
> Remove the drop-in + reload to revert.

---

## 5. CLIENT — build + tests  *(I build; you flash + tap)*

**Build recipe** (`client/CLAUDE.md`): `verify-deps` → `typecheck && test` → `assembleDebug` (JAVA_HOME=JBR)
→ install `app-arm64-v8a-debug.apk`. A **flag flip** = edit the one `export const <FLAG> = false as boolean;`
in `client/src/config.ts`, rebuild (no test re-run needed — the `as boolean` cast makes both branches
typecheck). **Committed defaults** (dark): `PUSH_UNIFIEDPUSH`, `GUIDED_AUTO_LADDER`, `TOR_DORMANCY`,
`T4_METRIC`, `APK_UPDATES`, `SYNC_TOR_TUNING`, `SYNC_LOW_BANDWIDTH`, `COMMUNITY_SEEDED_BRIDGES`,
`COMPACTION_V2` = **false**; `TRUST_RELAY_REJECT_CODES`, `TIMING_JITTER`, `NEGENTROPY_SYNC` = **true**.

| id | flag(s) | on-device action | observe | pass |
|---|---|---|---|---|
| **CORE** | none (committed defaults) | enroll → post → comment → ✦ vote → DM (acct 2) → scroll/load-older → pull-refresh | UI lands optimistically then confirms; `adb logcat StiqTor:I *:S` = one bind + `monitor: authenticated` | full loop works over Tor, matches master. **The baseline for every flag-ON test.** Needs acct 2 for DM |
| **T1** | `PUSH_UNIFIEDPUSH=true` (+ relay `PUSH_WATCHER=1` + ntfy-app/Orbot distributor) | register → force-stop app → acct 2 DMs the test acct → then remove distributor + repeat | `adb logcat \| grep -iE 'NEW_ENDPOINT\|push/register'` (204); `…'StiqUnifiedPushReceiver\|StiqSyncService\|StiqBackgroundSync'` wake chain | title-only notification from a force-stopped app; **no content crosses ntfy** (empty POST); no-distributor → `no_distributor` + polling still delivers |
| **T2** | `GUIDED_AUTO_LADDER=true` (build an OFF regression APK first) | open net → direct rung; block direct → escalation; reconnect same wifi → per-class memory; block all → exhaustion+retry; ConnectionSheet → reach→Snowflake | UI banner (`ladder.ts` `describePhase` copy); `adb logcat StiqTor:I *:S` = one bind per rung, `stopTor()` between; `grep ACCESS_FINE_LOCATION` = none | OFF = master-identical; ON = plain-language escalation, per-class memory, reach→Snowflake, one bind/rung, no location prompt. Escalation needs D3 network |
| **T4** | `TOR_DORMANCY=true` **+ `T4_METRIC=true`** (BASELINE off / DORMANT on, same low-end phone) | 5× COLD (`am force-stop`→relaunch) + 5× RESUME (bg >35s→resume); 20+ bg/resume cycles; community-switch + duress | `adb logcat \| grep '\[T4-METRIC\]'` → `usable dt=<ms> path=<cold\|resume> flag=<…>`; native `setDormant/setActive: SIGNAL …`; `grep -i hs_circuitmap` = 0 | resume-to-usable materially lower ON; zero `hs_circuitmap`; `stopTor()` still on switch/duress. Flip **both** flags back before committing |
| **T9** | `APK_UPDATES=true` (+ community join code carries `up`/`uf`/`af` + a signed higher-versionCode APK) | Settings → App updates → Check for updates → install | UI only (`SettingsScreen`): section appears only when ON+repo; check verifies index+app signer+version over Tor | hidden when off/no-repo; correct offer/up-to-date; wrong-signer/lower-version rejected; install reaches OS prompt. Needs D7 |
| **T10** | `SYNC_TOR_TUNING` and/or `SYNC_LOW_BANDWIDTH=true` | cold-sync then warm pull-refresh vs a defaults build | no JS logcat marker → feed converges (text intact); low-bw defers voice/picture to live REQ; relay-side reconcile frames (if logged) | feed converges; low-bw defers media + prefetches organizer/pinned. Leans on jest + relay logs (D8) |
| **T12** | `TRUST_RELAY_REJECT_CODES=true` (default) — **clients-first** | drive each reject class pre-flip (old relay) then post-flip (v3 relay): over-length, broadcast-as-nonadmin, DM-flood, token-exhaust, bad tag | UI renders `calm.text + nextStep`; confirm flip via NIP-11 `reject_codes_version`→3 | pre-flip = today's prose (no regression); post-flip = calm text, DM-flood auto-resends, terminal classes don't; no `[code]`/`blocked:` leak. DM-flood needs acct 2 |
| **T14** | `COMMUNITY_SEEDED_BRIDGES=true` (+ seeded join code from D4) | APK-A: pin Snowflake, WebTunnel, reach preset; APK-B: clean enroll on a moat-blocked net | UI dot→connected; `adb logcat \| grep -iE 'bootstrap\|snowflake\|webtunnel'` → 100%; native `startTor() …=webtunnel` | Snowflake+WebTunnel connect; reach→Snowflake; seeded WebTunnel bootstraps w/o moat (needs D3, else jest seeded-first ordering) |
| **T15** | `TIMING_JITTER=true` (default) | post/vote/comment/DM; background to schedule sync | no perceived latency (optimistic render instant); bg-sync period randomized ~15–26 min | writes still land; cadence randomized; `false` = byte-identical legacy timing |
| **T16** | `COMPACTION_V2=true` | use the community over many restarts vs a defaults build | `adb shell run-as com.stiq.client ls -l <files>/…` DB size before/after; jest `sqliteStore.test.ts` | DB bounded over churn; superseded replaceables pruned; feed content intact; no re-download storms |

---

## 6. End-to-end integration (Phase 5)

1. **Clients-first T12**: v3-aware client (default flags) against the **current prod relay** → confirm
   legacy prose, no regression. **Then** deploy the branch v3 relay (§3) → re-drive T12 → calm/code path.
2. **Push circuit**: relay `PUSH_WATCHER=1` (R4 green) + client `PUSH_UNIFIEDPUSH=true` + distributor →
   force-stopped app wakes on a DM from acct 2 (T1).
3. **Seeded bridge**: dashboard POST bridge + mint join code (D4) → client `COMMUNITY_SEEDED_BRIDGES=true`
   enrolls with it → WebTunnel bootstraps (T14) on a blocked net (D3).
4. **Governance loop**: dashboard tightens a limit / adds a label / adds a moderator (D2/D3) → a member
   device sees the change / gets the calm coded reject when it violates the new limit.

---

## 7. Rollback & safety

- **Every client feature** rolls back by flipping its `config.ts` const to the committed default +
  rebuild. Confirm ALL defaults before any commit (§5).
- **Relay**: `STIQ_RELAY_POW_DEFENSE=0` (IntroDoS-only); redeploy the prior v2 binary to revert the
  reject-code flip (clients degrade safely — clients-first). `PUSH_WATCHER=0` re-run removes the push
  block (units stay installed but unadvertised).
- **Dashboard dark gates**: remove the `darktest.conf` drop-in + `daemon-reload` + restart.
- **Archive restore** never clobbers live keys without `--force` and mints a **fresh onion** — safe to
  rehearse only on a fresh host.
- **Do NOT** flip `blind_required` / `holder_proof_required` on a community whose clients aren't already
  blind-posting / minting holder-bound tokens — it bricks posting. Default: verify they're correctly
  *advertised* in NIP-11 (`enforced.*`) and leave them dark.
