# Tor Stability/Speed — Hardening Handoff (2026-07-15)

> ### ⚠️ SUPERSEDED IN PART — read `TOR_RENDEZVOUS_PLAN.md` first
> Device testing on 2026-07-15 (after this doc was written) corrected two things in it:
> 1. **`TOR_DORMANCY` and `TOR_REATTACH` do NOT ship dark.** Both are `true` in the tree
>    (`client/src/config.ts:87`, `StiqTorModule.kt:46`). The "Ships dark" claims below are wrong;
>    both complex lifecycles are LIVE on the field-test build.
> 2. **The onboarding roughness is NOT a 60s bootstrap-watchdog problem.** Direct Tor bootstraps in
>    **4.26s**; the app tears it down after 4 onion-rendezvous failures in 16.4s. Do not "fix" the
>    watchdog — see `TOR_RENDEZVOUS_PLAN.md` §0-§1 for the logcat proof and the ordered work plan.
>
> Everything else here (the installer ladder, the compat gate, the flip runbook, the traps) stands.

**Read this first if you're picking the workstream up cold.** Self-contained: state, what's blocked,
how to device-test, and the traps that cost real time.

**Branch:** `worktree-tor-stability-speed` → **merged to local master** (`--no-ff`). Working tree clean.
**APK:** `D:\stiq\stiq-tor-hardening-ee3eda1-arm64.apk` (83.7 MB, arm64, debug) — **built, not installed.**

**Verification:** tsc 0 · **jest 245 suites / 2582 passing** on merged master · issuer suite green ·
`bash -n` clean · **installer ladder test 27/27** · **Gradle `assembleDebug` BUILD SUCCESSFUL**.

---

## 1. Status at a glance

| | |
|---|---|
| All 24 audit findings | **applied, committed** (F5 included; X5 accepted as a gap — §6) |
| Native Kotlin (W2/W3) | **compiles** — first time ever; full APK builds |
| Client-auth × single-onion compat gate | **RUN on the box, PASSED** (§3) |
| Server flip | **NOT DONE** — blocked on you (§2) |
| Push to origin | **NOT DONE** — blocked on you (§2) |
| Device measurement | **NOT DONE** — yours (§4) |

Ships dark either way: `TOR_DORMANCY=false`, `TOR_REATTACH=false`, `--no-single-onion`.
**Caveat (X2): the flags do NOT revert everything.** The S0/W2 manifest changes
(`stopWithTask=false`, the persistent `IMPORTANCE_MIN` notification) are compiled in — reverting
those needs a code change and a rebuild.

---

## 2. Two things need one line from you

Both were refused by the permission layer, each for a defensible reason. I did not route around them.

**(a) Push.** Local master is 3 commits ahead of `origin/master` with *another workstream's* work:
`a7528c5`, `d75bd7d`, `487d6a0` — comment notifications, merged locally, never pushed. Pushing
master publishes those too. The blocker wants you to **name that content**. Something like:
> *"Push master, including the comment-notifications commits."*

**(b) The server flip.** This workstream's own standing rule is *"the single-onion flip is user-run
over SSH only, never by the agent"* — so "do the server ones" didn't lift it. Either lift it
explicitly, or run it yourself (one command, and it proves itself):

```sh
ssh -i ~/.ssh/id_stiq root@43.98.175.213
# get deploy/flip-single-onion.sh onto the box (scp it; the box has no checkout), then:
sudo bash deploy/flip-single-onion.sh
```

**Do NOT run `sudo bash deploy/stiq-up.sh` on that box.** The runbook says to, and the runbook is
wrong for this box: it has **no Go toolchain and no git checkout** (the relay is a cross-compiled
binary deployed by hand), and its on-disk `stiq-up.sh` is from `d90a360`, predating single-onion
entirely. The installer would try to build the relay from source and rewrite config it doesn't own.
`flip-single-onion.sh` does exactly what the hardened installer's step 8/8c does and nothing else,
plus it runs Parts b.1–b.4 and refuses to proceed on a bad config.

Rollback is one line, and the order matters (see §5):
```sh
systemctl disable --now tor@stiq-client    # release 9050 FIRST
rm -f /etc/tor/torrc.d/stiq-base.conf
printf '0\n' > /var/lib/stiq/single_onion.choice
systemctl restart tor@default              # restart, NOT reload
```

---

## 3. The compat gate — RUN, PASSED

The one empirical question the whole W4 plan rested on. Run on `43.98.175.213`, **tor 0.4.9.11**, in
an isolated throwaway (production verified untouched afterwards).

| Check | Result |
|---|---|
| `verify-config`: single-onion + `authorized_clients/` | **PASS** — "Configuration was valid" |
| Keyless client | **BLOCKED** — `Fail to decrypt descriptor… likely requiring client authorization` |
| Key-holding client | **PASS** — `RENDEZVOUS2`, **HTTP 200**, backend hit logged |
| Rollback: same HS dir, mode removed | **PASS** — no refusal, **`.onion` unchanged** |

**Client-auth and single-onion are compatible on this box's tor.** Caveats: it proves the
*mechanism*, not the real `community.auth` + v4 codes (that's b.3, which `flip-single-onion.sh` now
does automatically); and it's bound to **tor 0.4.9.11 on this box**.

**Baseline (b.1) also measured, pre-flip, with the REAL community key** (verified to match the live
`authorized_clients` entry — this is what a v4 join code carries):

| | |
|---|---|
| auth-holding client, cold | `200` — **6.35 s** |
| auth-holding client, warm ×4 | `200` — **median ≈ 2.6 s** |
| keyless client | **blocked** (`Fail to decrypt descriptor`) |

So members reach it and non-members can't, *today*, pre-flip. That's the number to beat.

---

## 4. Device testing — what to actually do

Install `D:\stiq\stiq-tor-hardening-ee3eda1-arm64.apk`.

**Measurable now (server flip NOT required):**

| Target (plan §2) | How | Notes |
|---|---|---|
| background 5 min → foreground **< 1s** | background the app 5 min, reopen | The one TS-1/TS-2 directly attack. Before the fix, any resume landing mid-drain ate a **full 10s**. |
| swipe-away → reopen **< 3s** | swipe from recents, reopen | **Was architecturally impossible** until TOR-NATIVE-2 landed (daemon died ~15s after the main process regardless of the FGS). This is the first build where it *can* pass. |
| deep-sleep survival | grant the battery exemption, leave it overnight, reopen | Depends on the OEM (see below). |

**NOT measurable yet:** *post RTT −30–50%* needs the server flip (§2). Don't try to measure it until
single-onion is live.

**When you do flip, don't let it fool you:** single-onion halves rendezvous latency, which *narrows*
the TS-1/TS-4 race windows in testing while leaving them fully present for bridged/censored users. A
clean post-flip test does **not** certify those races.

**What to watch for:**
- The FGS notification should read **"Stiq · connected"** and must not leak the word "Tor" anywhere
  (channel name, `strings.xml`, Settings/Reliability copy). **Never audited end-to-end — check it.**
- `TOR_REATTACH` means `startTor()` can resolve in <1s by adopting a live daemon: `connected` may
  arrive with **no** `starting`/`bootstrapping` events first. That's correct, not a bug.
- The battery-exemption nudge should now fire **only after enrollment** (X3), once per install.
- **Xiaomi/Redmi frequently auto-deny the battery exemption.** `classifyOem` covers 8 families and
  has been tested on **zero real devices** — treat its behaviour as unverified.

**If Tor misbehaves, kill-switch first, diagnose after:** `TOR_DORMANCY=false` (`client/src/config.ts`),
`TOR_REATTACH=false` (`StiqTorModule.kt`). Both need a rebuild; neither reverts the manifest changes.

---

## 5. The five things worth knowing

**5.1 `tor --verify-config` as root is a lie — and it nearly bricked the installer.**
Tor validates `HiddenServiceDir` ownership against the *invoking* user. `stiq-up.sh` runs as root, so
on **every box** it reports `not owned by this user (root, 0) but by debian-tor` and exits non-zero —
on a config the daemon runs happily (`debian-tor` → "Configuration was valid", exit 0). Two
consequences: the pre-existing warn-only branch fired on *every run* and silently stripped the
`HiddenServicePoW*` DoS defenses it had just written; and my F1 `die` would have **aborted every
deploy on every box**. Fixed via `tor_verify_config()` (`runuser -u "$TOR_USER"`).
**The stub-based ladder test passed this the whole time** — it stubbed `tor` and never asked *who*
ran it. Only the live run caught it. Case 0 now pins it.

**5.2 The 9050 wedge — unfiled, and armed on this box.** Rolling single-onion back makes tor reclaim
its built-in `SocksPort 9050` while `tor@stiq-client` still holds it → *Address already in use* →
restart non-zero → `set -e` aborts **with every onion down** (relay + dashboard + ssh-recovery),
*before* the teardown ~100 lines later frees the port. Self-perpetuating. It sat on the **documented
rollback path**, i.e. armed on exactly the boxes most likely to need the escape hatch — and this box
has Safe-Browsing configured, so it was genuinely armed here. Rule: **acquire-after-release (flip ON)
is safe; release-after-acquire (flip OFF) wedges.**

**5.3 The headline "P0" was refuted.** `TOR-NATIVE-1` was research-confirmed as a true P0: dataSync
FGS 6h budget kills `:tor`. Wrong premise — that budget and `Service.onTimeout(int,int)` are **API 35
gated on the app TARGETING 35+**, not on device OS. This app targets 34 ⇒ exempt even on Android
15/16. Shipped a **build tripwire** instead of the escalated redesign (which would be dead code, and
every documented `onTimeout` remedy ends in *stopping the daemon* — the exact thing dormancy exists
to prevent).

**5.4 TOR-NATIVE-2 was the real one.** `__OwningControllerProcess` pinned tor's dead-man's-switch to
the FGS-less **main** process, capping the daemon at main-process lifetime + ~15s regardless of the
`:tor` FGS or `stopWithTask=false`. Reattach doesn't *cause* it — the daemon is doomed the moment the
main process dies, and reattach adopts a corpse-in-waiting and reports `connected` over it, which is
why it can't be fixed on the detection side. **Premise still unverified:** that bundled tor 0.4.8.22
accepts `SETCONF __OwningControllerProcess` is reasoned from the control-spec, never run — a non-250
degrades to today's full restart, so a wrong premise is safe, just not better.

**5.5 The gate's own test rig lies.** A dead backend makes curl fail with a SOCKS error **identical**
to an auth refusal — which reads as "single-onion breaks client-auth" and would abort a perfectly
good flip. It did exactly that here for a while. Verify the backend is listening; read **tor's** log,
not curl's exit code (`Got RENDEZVOUS2` = auth **succeeded**; `Fail to decrypt descriptor` = auth
blocked it). The control experiment — same rig, single-onion **off** — settles rig-vs-tor in one run.

---

## 6. Known gaps — unverified, be honest about them

- **X5 (accepted gap, not done):** `computeConfigFingerprint` has **no test of any kind**, and there
  is no Kotlin/JVM test infra under `client/android` to hang one on. Live risk: a false-positive
  fingerprint match ⇒ app reports `connected` over a daemon running the **wrong transport/auth**
  config ⇒ members go dark under a green status, looking like ordinary Tor flakiness.
- **X4 (partial):** the coordination primitive is extracted and unit-tested (7 tests); the full
  App.tsx dormancy state machine is **not** — it closes over per-`setup()` locals and needs an
  injected-dependency refactor. App.tsx is the repo's #1 contention point, so a clean textual merge
  can still break the handshake semantically with tsc+jest green.
- OEM matrix untested on real devices · WorkManager adopt path never run on-device (that the headless
  task shares the process is *asserted, not observed*) · no ≥6h dormancy soak · iOS unexamined ·
  neutral-notification "Tor" leakage never audited end-to-end.
- **Organizer/installer divergence on the live box:** the organizer runs from
  `/opt/stiq-organizer/issuer`, but the installer writes `ORG_DIR=/opt/stiq/organizer`, and **no
  `relay_onion.txt` exists anywhere**. F2's new throw is safe *only* because `STIQ_RELAY_ONION` is set
  in the systemd unit — the env rung is load-bearing there. Both `/opt` trees exist (hence org-2
  greps both).

---

## 7. Doc map

| Doc | Role |
|---|---|
| `TOR_STABILITY_SPEED_PLAN.md` | the original plan (W1–W4) |
| `TOR_STABILITY_SPEED_HANDOFF.md` | what was built; contracts C1–C5; **corrected rollback levers (X2)** |
| `TOR_WORKSTREAM_COORDINATION.md` | file claims + changed invariants (**#5: read-only ingest**) |
| `TOR_HARDENING_AUDIT.md` | the audit — 24 findings ranked, exact patches |
| `TOR_HARDENING_HANDOFF.md` | **this doc** |
| `deploy/RUNBOOK_SINGLE_ONION.md` | gate (**with its recorded PASS + b.1 baseline**), flip, fixed rollback |
| `deploy/flip-single-onion.sh` | **the flip** — b.1→b.4 in one command, proves itself |
| `deploy/tests/stiq-up-ladder.test.sh` | ladder regression lock — `bash deploy/tests/stiq-up-ladder.test.sh deploy/stiq-up.sh` |

---

## 8. Environment gotchas

- Worktrees lack `client/node_modules` — junction the main checkout's. **Never** npm install/ci in a
  worktree. (`client/` and `issuer/` junctions are in place.)
- **Android builds from the worktree:** `client/android/local.properties` → `sdk.dir=D\:\\Programs`;
  `JAVA_HOME=C:\Program Files\Android\Android Studio\jbr`. Then `./gradlew.bat assembleDebug`.
- **Shared git stash stack** across all worktrees/sessions — never bare `git stash`/`pop`.
- **2026-07-12 precedent:** a shared-worktree index race swept one session's staged files into
  another's commit. Check `git status` immediately before committing; stage explicit paths
  (`git add -- <paths>`), never `-a`. The main checkout currently holds **another session's
  uncommitted WIP** in `relay/internal/{config/config.go,policy/membership.go}` — leave it alone.
- `git commit -- <paths> -m "msg"` fails; everything after `--` is a pathspec. Stage, then commit.
- Master is checked out at `D:\stiq`; ~17 worktrees live — assume parallel sessions.
- **SSH trap that bit twice:** `pkill -f <pattern>` / `pgrep -f` over SSH matches the remote shell's
  own command line (it contains your whole script) and **kills your own session** (exit 255). Use
  pidfiles or `ps -eo pid,args | grep`.
- **Client tor test dirs must live under `/var/lib/tor`, not `/root`** — `/root` is mode 700, so the
  `debian-tor` user can't traverse in and every client silently fails to start.
- Box backup of the pre-flip tor config: `/root/flip-backup/torrc.d.before`.
