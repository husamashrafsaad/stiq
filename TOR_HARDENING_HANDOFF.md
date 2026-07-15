# Tor Stability/Speed — Hardening Phase Handoff (2026-07-15)

**Purpose:** durable state for the hardening pass, so a context compaction loses nothing.

**Branch:** `worktree-tor-stability-speed` · **status: all audit findings applied, verified, and committed.**

---

## 1. Headline

Every item on the hardening list is **done**, including the two the previous handoff listed as
operator-owned and untestable-from-here:

- **The compat gate has been RUN — and it PASSED.** The single empirical question the entire W4
  server plan rested on is answered (§4).
- **The native Kotlin has been COMPILED** — for the first time ever — and a full arm64 APK builds.
  That was coverage gap #1.

Verification at the end of the pass: **tsc 0 errors · jest 244 suites / 2524 passing · issuer suite
green · `bash -n` clean on both shell scripts · new installer ladder test 25/25 · Gradle
`assembleDebug` BUILD SUCCESSFUL.**

---

## 2. What changed this pass (8 commits on top of `db9dd7e`)

| Commit | Slot |
|---|---|
| `792bbc2` | **server** — installer fail-safe ladder (F1), remembered single-onion (F6), the 9050 release, + a new ladder regression test, + RUNBOOK rewrite with the gate results (F4, org-2) |
| `0fc0033` | **TS-2 + TS-1** — ownership leak + abort checkpoint in the EOSE drain |
| `6fbf9b5` | **Kotlin P2 batch** — TOR-NATIVE-2/3/4/5/6 |
| `a7413ff` | **X2 + org-3** — honest rollback story, background-sync scope |
| `66ac9d7` | **TS-3/4/5 + X3** — ownership guards via one extracted primitive; nudge gating |
| `89e646e` | **TOR-NATIVE-1** — targetSdk tripwire (the P0 that wasn't) |
| `bfeec76` | **F2 + org-4** — relay-URL resolution, organizer `/health` |
| `b7ed1e6` | **F3** — live-state probe in the defense check |

Kill switches unchanged and still honoured: `TOR_DORMANCY=false`, `TOR_REATTACH=false`,
`stiq-up.sh --no-single-onion`. **They are not a full rollback** — see X2 in
`TOR_STABILITY_SPEED_HANDOFF.md`: the S0/W2 manifest changes (`stopWithTask=false`, the persistent
notification) are compiled in and need a rebuild to revert.

---

## 3. The three findings worth remembering

**3.1 The 9050 wedge — unfiled, live, on the rollback path.** With single-onion off,
`stiq-base.conf` is gone and tor reclaims its built-in `SocksPort 9050` — but `tor@stiq-client`
still holds it ⇒ *Address already in use* ⇒ restart non-zero ⇒ `set -e` aborts **with every onion
down**, before step 8c's teardown (~100 lines later) ever frees the port. Self-perpetuating.
It sat on the **documented rollback path**, i.e. armed on exactly the boxes most likely to need the
escape hatch, and F1's auto-degrade would have walked into it too. **This box has Safe-Browsing
configured, so it was genuinely armed here.** Rule now encoded and tested: acquire-after-release
(flip ON) is safe; release-after-acquire (flip OFF) is not.

**3.2 The "P0" was refuted.** `TOR-NATIVE-1` was research-confirmed as a true P0 — and the platform
premise was wrong. The dataSync 6h budget and `Service.onTimeout(int,int)` are API 35, gated on the
app **targeting** 35+, not on the device's OS. This app targets 34 ⇒ exempt even on Android 15/16.
Fix is a build tripwire, not the escalated redesign (which would be dead code, and every documented
`onTimeout` remedy ends in stopping the daemon — the exact thing dormancy exists to prevent).

**3.3 TOR-NATIVE-2 was the real one.** `__OwningControllerProcess` pinned tor's dead-man's-switch to
the FGS-less **main** process, capping the daemon at main-process lifetime + ~15s regardless of the
`:tor` FGS. The W2 stickiness work bought nothing past ~15s, which made "swipe → reopen < 3s"
*architecturally* unmeetable rather than merely unmet. Now adopted via SETCONF in `tryReattach`.

---

## 4. The compat gate — RUN, PASSED (2026-07-15)

Run on `root@43.98.175.213`, **tor 0.4.9.11**, in a fully isolated throwaway instance. Production
was never touched, and that was verified afterwards (`/etc/tor/torrc.d` unchanged, `tor@default`
active, relay onion unchanged, `community.auth` intact).

| Check | Result |
|---|---|
| `tor --verify-config`: single-onion + `authorized_clients/` | **PASS** — "Configuration was valid" |
| Keyless client | **CORRECTLY BLOCKED** — `Fail to decrypt descriptor… likely requiring client authorization` |
| Key-holding client (`ClientOnionAuthDir`) | **PASS** — `RENDEZVOUS2`, **HTTP 200**, backend hit logged |
| Rollback: same HS dir relaunched with the mode removed | **PASS** — no refusal, **`.onion` unchanged** |

**Client-auth and single-onion are compatible on this box's tor.** Caveats kept honest:
1. This proves the **mechanism** in isolation, **not** the real relay onion's real `community.auth`
   + real v4-code key — that's Part (b.3), still outstanding.
2. Bound to **tor 0.4.9.11 on this box**. Re-run on any other box/version.

**Two traps found while running it, both now documented in the runbook:**
- `tor --verify-config` warns *"If HiddenServiceNonAnonymousMode is changed, Tor will refuse to
  launch hidden services from the same directories."* Read literally, rollback would cost the
  `.onion`. **Empirically it does not bite on 0.4.9.11** — tested end-to-end, address survived.
- The gate's own rig lies. A dead backend makes curl fail with a SOCKS error **identical** to an
  auth failure — which reads as "incompatible" and would abort a perfectly good flip. Verify the
  backend is listening, and read **tor's** log, not curl's exit code: `Fail to decrypt descriptor`
  = auth blocked it; `Got RENDEZVOUS2` = auth succeeded and anything after is your backend. The
  control experiment (same rig, single-onion **off**) distinguishes the two in one run.

---

## 5. What is left

| # | Item | Owner | Note |
|---|---|---|---|
| 1 | **Flip the server to single-onion** | you (SSH) | Now unblocked: gate passed, installer hardened + tested. `sudo bash deploy/stiq-up.sh` on the box. Not done here — it changes the live community's relay, so it's your call, not an agent's. |
| 2 | **Part (b.3) — real-onion auth check** | you | The gate proved the mechanism; this proves the REAL `community.auth` + v4 codes still gate after the flip. The one check that actually matters to members. |
| 3 | **Measure on-device** | you (device) | None of plan §2's targets measured: bg→fg <1s, swipe→reopen <3s, post RTT −30–50%, deep-sleep survival. The APK is built (§6). |
| 4 | **Push** | you/me | Local master carries **3 unpushed commits from another workstream** — see §7. |

**Still-unverified (unchanged by this pass, be honest about them):** OEM matrix (`classifyOem`
covers 8 families, zero real devices; Xiaomi frequently auto-denies the exemption) · WorkManager
adopt path never run on-device · tor 0.4.8.22 SETCONF semantics for `__OwningControllerProcess`
(reasoned from control-spec, not run — a wrong premise degrades to today's full restart) · the
neutral-notification claim never audited end-to-end for "Tor" leakage · iOS unexamined · no ≥6h
dormancy soak.

**Do not let post-flip testing certify the races.** Single-onion halves rendezvous latency, which
*narrows* the TS-1/TS-4 windows in testing while leaving them fully present for bridged/censored
users.

---

## 6. Build

Full `assembleDebug` **BUILD SUCCESSFUL** from the worktree (`local.properties` → `sdk.dir=D:\Programs`,
JDK = Android Studio's `jbr`). The Kotlin compiles — none of the four complaints predicted for the
native batch materialised.

`client/android/app/build/outputs/apk/debug/` → `app-arm64-v8a-debug.apk` (83.7 MB).

---

## 7. The push consequence — read before pushing

Local `master` is **3 commits ahead of `origin/master`**, and they are **not this workstream's**:

```
a7528c5 fix(stiq): make hybrid comment threads self-describing (marked p tags)
d75bd7d fix(stiq): notify on replies to my comments, not just my posts
487d6a0 fix(stiq): surface comment notifications + split push from in-app gating
```

That's the comment-notifications workstream, merged locally and never pushed. **Pushing master
publishes it too**, not just the Tor work. It is finished, tested work (jest 2551 at the time), so
this is expected rather than alarming — but it should be a decision, not a surprise.

---

## 8. Doc map

| Doc | Role |
|---|---|
| `TOR_STABILITY_SPEED_PLAN.md` | the original plan (W1–W4) |
| `TOR_STABILITY_SPEED_HANDOFF.md` | what was built; contracts C1–C5; **corrected rollback levers (X2)** |
| `TOR_WORKSTREAM_COORDINATION.md` | file claims + changed invariants (**#5 now scoped: read-only ingest**) |
| `TOR_HARDENING_AUDIT.md` | the audit — 24 findings ranked, exact patches, cross-level risks |
| `TOR_HARDENING_HANDOFF.md` | **this doc** — final state of the hardening pass |
| `deploy/RUNBOOK_SINGLE_ONION.md` | the gate (**now with its recorded PASS**), the flip, the fixed rollback |
| `deploy/tests/stiq-up-ladder.test.sh` | regression lock on the installer ladder — `bash deploy/tests/stiq-up-ladder.test.sh deploy/stiq-up.sh` |

---

## 9. Environment gotchas

- Worktrees lack `client/node_modules` — junction the main checkout's. **Never** npm install/ci in
  a worktree. (Junction in place; `issuer/node_modules` now likewise.)
- Android build from the worktree works: write `client/android/local.properties` with
  `sdk.dir=D\:\\Programs`, set `JAVA_HOME` to Android Studio's `jbr`.
- The **git stash stack is shared** across all worktrees and live sessions — never bare
  `git stash`/`pop`.
- **2026-07-12 precedent:** a shared-worktree index race swept one session's staged files into
  another's commit. Verify `git status` immediately before committing; stage explicit paths
  (`git add -- <paths>`), never `-a`.
- `git commit -- <paths> -m "msg"` fails — everything after `--` is a pathspec. Stage, then commit.
- Master is checked out at `D:\stiq`; git refuses a second checkout, so master ref updates happen
  there. ~17 worktrees live — assume parallel sessions.
- **SSH gotcha that bit twice:** `pkill -f "<pattern>"` / `pgrep -f` over SSH matches the remote
  shell's own command line, which contains your whole script — killing your own session (exit 255).
  Use pidfiles, or `ps -eo pid,args | grep`.
