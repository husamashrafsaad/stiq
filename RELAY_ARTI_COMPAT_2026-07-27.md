# Relay ↔ Arti compatibility check — 2026-07-27

Investigation only. **No server changes made, no code edited.** Everything below was gathered via
read-only SSH (`ssh -i ~/.ssh/id_stiq root@43.98.175.213`) — `cat`, `systemctl status`, `ss`,
`tor --version`/`--list-modules`/`--verify-config`, `journalctl`, `ps`, `docker ps`, a loopback
`curl` for NIP-11 — plus a read of this repo's `relay/`, `deploy/`, `issuer/deploy/`, and
`client/arti-ffi/` trees, and four same-day (2026-07-27) research docs already sitting in this
working tree (`docs/ARTI_MIGRATION_DECISION.md`, `ARTI_UPGRADE_EVALUATION_2026-07-27.md`,
`BRIDGE_DIAGNOSIS_ARTI_2026-07-27.md`, `HANDOFF_ARTI_HARDENING_AND_REFRESH_2026-07-27.md`).
SSH worked on the first attempt; nothing here is inferred from failure.

**Important framing:** the client-side Arti work this report checks the server against is itself
**uncommitted, in-progress work** on `claude/beat-bitchat-perf` (worktree `D:\w\bbperf`, last
commit `5468c886`, "28 modified files… nothing committed or pushed yet" per the handoff doc). This
is a compatibility check of a shipped server against an unshipped client — several of the findings
below are things the client-side work already knows about itself, not new discoveries; where that's
true I've said so.

---

## Executive summary

| Question | Answer |
|---|---|
| Tor version | **0.4.9.11**, official Tor Project apt repo (`deb.torproject.org`), current. Not the stale `0.4.6.10-1` Ubuntu-universe copy that caused the earlier EOL outage — that package is present in `apt policy` output but at a lower version, never selected. |
| Onion-service PoW (prop327) | **`HiddenServicePoWDefensesEnabled 1`, `PoWQueueRate 250`, `PoWQueueBurst 2500`** live on the relay onion. `pow` module compiled in (`tor --list-modules` → `pow: yes`). Client has `hs-pow-full` compiled in too. **Neither side has ever been tested against an actually-loaded queue** — this is the single biggest open risk (§3). |
| Biggest compatibility risk found | Not on the server. `client/arti-ffi`'s current `arti-client` pin (0.28.0, Mar 2025) is ~16 minor versions / 15 months behind latest (0.44.0), and Arti's own changelog says 2.4.0 fixed "a number of bugs affecting onion service client connectivity" — and there is a **live, reproduced, currently-open bug** where this exact relay's onion is unreachable from the Arti client over an obfs4 bridge (`Failed to obtain hidden service circuit`) while direct access to the same onion works fine (§4). |
| Relay health | `stiq-relay` (khatru/Go) and `stiq-organizer` (Node) both active, healthy, low resource use. Relay has **no code path that can even see** which Tor engine a connection came from (§5). |
| Drift found | A real naming bug in `relay/deploy/tor_defense_check.sh` (§6.1); an undocumented second Nostr relay container running on the box (§6.2); a documented-vs-actual mismatch on the "zero logging" claim, which turns out to be an intentionally-enabled optional feature (§6.3); one onion with no client-auth key where its siblings have one (§6.4). |

---

## 1. Tor version + health

```
Tor version 0.4.9.11.
Tor compiled with GCC version 11.4.0
relay: yes / dirauth: yes / dircache: yes / pow: yes
```

- Installed from `https://deb.torproject.org/torproject.org jammy/main` (`dpkg -l` shows
  `0.4.9.11-1~jammy+1`; `apt-cache policy tor` shows this as the installed+candidate version at
  priority 500, with the stale Ubuntu-universe mirror's `0.4.6.10-1` visible only as a
  never-selected lower-version alternative at the same priority — apt picks by version when
  priorities tie, so there's no ambiguity here). `/etc/apt/sources.list.d/tor.list` points at the
  official repo with the correct signed-by keyring.
- `tor --list-modules` → `pow: yes`. The daemon *can* run the PoW defense; it isn't silently
  no-op'ing due to a build without the `equix` module (a real failure mode the repo's own
  `tor_defense_check.sh` specifically guards against).
- `tor --verify-config` as **root** fails ("not owned by this user… Failed to configure rendezvous
  options") — this is the exact, already-documented false negative from `RUNBOOK_SINGLE_ONION.md`
  (Tor checks `HiddenServiceDir` ownership against the invoking user). As **`debian-tor`** (the
  daemon's real user, via `runuser -u debian-tor -- tor --verify-config`): **`Configuration was
  valid`**, exit 0. Reproduced verbatim, including the "non-anonymous mode" warning.
- `tor@default` has been running 11 days (since the torrc.d drop-ins were last written, Jul 16),
  **zero `[warn]`/`[err]` lines in `journalctl` over the last 7 days**, **zero consensus-related
  lines in the last 30 days**. No crash loop, no restart churn.
- `cached-microdesc-consensus` (55 MB `cached-microdescs` + an 11 MB `.new` delta) is fresh as of
  today — the daemon is actively bootstrapped and syncing normally, not wedged.
- **Recurrence check for the prior EOL-tor outage** (repo memory: `stiq-tor-eol-consensus-outage`,
  tor 0.4.6.10 losing consensus for 5 days): `unattended-upgrades` is enabled and its *live log*
  (not just the static config template, which doesn't literally mention `torproject`) shows
  `Allowed origins are: … origin=TorProject`, running multiple times a day, most recently today
  (`2026-07-27 09:05:48 … No packages found that can be upgraded unattended` — i.e. tor is already
  fully current). **The fix from that earlier incident is not just applied once, it's
  self-maintaining.** No `/var/run/reboot-required`.

**Verdict: current, supported, matches what `RUNBOOK_SINGLE_ONION.md` recorded on 2026-07-15
exactly (0.4.9.11), and is set up to stay that way.** No staleness risk found.

---

## 2. Onion service configuration

`/etc/tor/torrc` is a two-line stub (`DataDirectory`, zero-logging, `ExitRelay 0`,
`ExitPolicy reject *:*`) plus `%include /etc/tor/torrc.d/*.conf` — matching the repo's documented
"merged drop-ins" model (`relay/deploy/torrc`'s own header explains this is a reference file, not
what's literally installed). Confirmed live drop-ins:

**`stiq-base.conf`** (single-onion, process-wide):
```
SocksPort 0
HiddenServiceNonAnonymousMode 1
HiddenServiceSingleHopMode 1
```
This **is live in production** — not just gate-tested. `tor --verify-config`'s own output proves
it was actually parsed and applied: `HiddenServiceSingleHopMode is enabled; disabling
UseEntryGuards` + the `NON-ANONYMOUS` warning. This matches `deploy/stiq-up.sh`'s
`RELAY_SINGLE_ONION=1` default and is exactly the state `RUNBOOK_SINGLE_ONION.md` describes as
having passed its client-auth compatibility gate on 2026-07-15. **This only affects the server's
own path to its rendezvous point — it does not change how any client (C-tor or Arti) reaches the
onion.** From a client's perspective this is a completely normal v3 `.onion`.

Three v3 hidden services run on this one tor process:

| Onion | Forwards to | Intro-DoS | PoW | Client-auth |
|---|---|---|---|---|
| **stiq-relay** | `80 → 127.0.0.1:3334` | `Rate 25/s, Burst 200/s` (explicit) | `Enabled, QueueRate 250, QueueBurst 2500` | **ON** — `authorized_clients/community.auth` present (71 bytes) |
| **stiq-dashboard** | `80 → 127.0.0.1:7799` | Enabled, no rate/burst override (tor's compiled-in default applies) | `Enabled, QueueRate 250, QueueBurst 2500` | **ON** — `authorized_clients/organizer.auth` present |
| **stiq-ssh** | `22 → 127.0.0.1:22` | none configured | none configured | **OFF** — `authorized_clients/` exists but is **empty** (see §6.4) |

All three `HiddenServiceDir`s have a present, non-empty `hostname` file (descriptor material
exists on disk with the right permissions, `debian-tor:debian-tor`, mode 0700/0600). I did **not**
attempt to resolve any of them from outside — that needs an external vantage point with its own
Tor client, which this SSH session can't provide (the repo's own `relay/deploy/README.md`
verification checklist says the same: these checks "cannot be run in CI or on a dev workstation").

For continuity with the other same-day docs already in this tree (`HANDOFF_ARTI_HARDENING_AND_
REFRESH_2026-07-27.md` §5.2 already states this address in full, and top-level `*.md` files are
excluded from the public export per this repo's own rules): the relay onion is
`3uuljqeievngydytuwjxviz4wjf3pjajqpxjv722pnjtbym5jq7iayyd.onion`. I have **not** included any of
the actual key material (`hs_ed25519_secret_key`, the contents of `community.auth`/
`organizer.auth`, the diagnostics token, or `STIQ_ONION_AUTH_KEY`) anywhere in this document —
only confirmed each exists, is non-placeholder, and is permissioned correctly.

Two harmless leftovers: `stiq-relay.conf.bak.1783757246` / `.bak.1783757286` sit in `torrc.d/`
(dated Jun 20, presumably from an earlier `flip-single-onion.sh` run). Tor's own
`%include /etc/tor/torrc.d/*.conf` glob (confirmed literally in `/etc/tor/torrc`) does not match
`.bak` files, so these are inert — flagging only in case they weren't meant to be left behind.

---

## 3. Onion-service PoW (prop327) — the central open question

**Server side — confirmed, precisely:**
```
HiddenServicePoWDefensesEnabled 1
HiddenServicePoWQueueRate 250
HiddenServicePoWQueueBurst 2500
```
live on both `stiq-relay` and `stiq-dashboard`, byte-for-byte matching `relay/deploy/torrc`'s
reference copy. The daemon has the `pow` (equix) module compiled in, so this isn't a
silently-disabled directive — `tor --verify-config` accepted the whole config cleanly, which it
would refuse to do if `HiddenServicePoWDefensesEnabled` were set on a build lacking the module.

**The behavior that matters:** prop327 **deprioritizes, it does not reject.** An idle or
lightly-loaded introduction point serves a client that ignores `pow-params` in the descriptor
exactly as well as one that solves the puzzle. The differential treatment — real clients that
solved a puzzle get served ahead of everyone else — only activates once the intro queue actually
exceeds `PoWQueueRate`/`Burst`. This means **any connectivity test run against this relay while it
is quiet proves nothing about whether a client's PoW-solving path actually works.**

**Client side (from `client/arti-ffi/Cargo.toml` + three same-day docs already in this tree):**
the `hs-pow-full` `arti-client` feature is enabled specifically because of this relay's config —
the Cargo.toml comment names the exact directive and queue numbers as the reason. It compiles
clean for `aarch64-linux-android` (0 errors). But every one of the three docs that discuss it
independently lands on the same caveat, in these words:

- `docs/ARTI_MIGRATION_DECISION.md`: *"What is not established is behavior under an actually-loaded
  queue… No test or device run in this repository exercises a loaded queue. Treat client-side PoW
  as present in the binary, not verified in practice."*
- `BRIDGE_DIAGNOSIS_ARTI_2026-07-27.md`: *"the gap was invisible in testing and would only have
  bitten under exactly the load the defense exists for."*
- `HANDOFF_ARTI_HARDENING_AND_REFRESH_2026-07-27.md`: `hs-pow-full` listed under "Arti/Tor items"
  as *"enabled (not yet exercised under real load)."*

**This is, in my assessment, the sharpest unresolved question this investigation was asked to
answer, and the honest answer is: nobody knows yet.** The server demands a real Equi-X solution
once its queue passes 250/s (burst 2500); the client claims to be able to produce one; nothing on
either side has verified that claim end-to-end. A secondary, unresolved sub-question: `arti-client`
is pinned at `0.28.0` (2025-03-03) — I found no source-level confirmation of whether `hs-pow-full`'s
implementation was already mature at that version or hardened later (restricted discovery, a
comparable feature, is known to have only "stabilised" at 0.36.0, several versions later — whether
PoW followed a similar maturation curve is unverified either way).

**Recommendation (write-down only): before relying on this in front of real users, run a loaded-
queue test** — synthetically push the relay onion's intro-point queue past 250 requests/sec
(disposable circuits are sufficient; no real traffic needed) and confirm a real Arti-backed client
still gets served within a reasonable time window, not just that an idle-relay connect succeeds.

---

## 4. What would behave differently for Arti vs. C-tor

Working through the specific mechanisms named in the brief:

- **Descriptor format/version.** `HiddenServiceVersion 3` only, everywhere on this box — v2 has
  been dead network-wide for years, so this isn't a choice either engine gets to make. The one
  variable is the `pow-params` certificate extension prop327 adds to the v3 descriptor; it's
  defined as an optional/ignorable extension, so a client that doesn't parse it simply skips
  solving and takes its chances in the undifferentiated queue — it cannot cause a hard failure,
  only the prioritization effect already covered in §3.

- **Intro-point / rendezvous behavior — the one concrete, already-reproduced difference.**
  `HANDOFF_ARTI_HARDENING_AND_REFRESH_2026-07-27.md` §5.2 documents a live, currently-open bug:
  an Arti client that bootstraps over an obfs4 bridge fails to reach **this exact relay's onion**
  with `kind=TorAccessFailed … Failed to obtain hidden service circuit`, while the same client
  reaching the same onion **directly** (no bridge) succeeds. It's already been triaged in-repo as
  *not* descriptor parsing, *not* client-auth, and *not* PoW (a non-PoW-aware direct client
  succeeds). **This is real and matters, but it is not a server-side gap** — the relay's
  intro-point configuration is identical regardless of how or whether a client used a bridge to
  reach the Tor network in the first place; there is nothing on this host that plausibly causes it
  or that could be changed to fix it. Net effect for the compatibility question this investigation
  is answering: **any STIQ member relying on a bridge (i.e. anyone facing active blocking) cannot
  reach this relay from the current Arti build at all, independent of anything server-side.** The
  repo already has a lead on it (Arti product 2.4.0's changelog claims "fixes for a number of bugs
  affecting onion service client connectivity" — a version well past STIQ's current 0.28.0 pin).

- **Congestion control (prop324).** Tor 0.4.9.11 fully supports negotiating it on hidden-service
  circuits — nothing to configure server-side, it's protocol-level and consensus-driven, not a
  torrc directive. `arti-client` 0.28.0, STIQ's current pin, predates Arti's *own* support for it
  entirely: congestion control reached "stable, opt-in via `flowctl-cc`" at `arti-client 0.43.0`
  (Arti 2.4.0, 2026-06-01) and "on by default" at `0.44.0` (Arti 2.5.0, 2026-06-30) — both well
  after 0.28.0 (2025-03-03). Tor's negotiation is designed to fall back gracefully to legacy
  fixed-size windows when either side lacks support, so **this is not a breakage, only a
  currently-unrealized performance win** that a future `arti-client` version bump would pick up
  for free (already tracked in-repo as "Task #18" in the hardening handoff). Nothing for the
  server to change.

- **Relay-side rate limiting / DoS defenses (`DoSCircuitCreation*`, `DoSConnection*`,
  `DoSRefuseSingleHopClientRendezvous`, connection limits).** Grepped for all of these across
  every torrc file on the box (`/etc/tor/torrc` + all of `/etc/tor/torrc.d/*.conf`) — **none are
  set anywhere.** More to the point, **none of them apply to this deployment at all**: those
  options are relay-role defenses against circuit/connection floods arriving at an `ORPort`, and
  this box has no `ORPort` anywhere (`ExitRelay 0`, `ExitPolicy reject *:*`, confirmed by grep) —
  it is a service-only node, never a public relay or rendezvous point for anyone else's traffic.
  The only DoS-relevant knobs that actually govern this deployment are the per-hidden-service ones
  already covered in §2/§3 (Intro-DoS + PoW), and both inspect *what arrives at the introduction
  point*, not *which client software sent it* — so neither one can single out an Arti client
  differently from a C-tor client by construction.

**Bottom line for item 4:** the only real, observed Arti-vs-C-tor asymmetry is the bridge-onion
circuit failure above, and it's a client-side/PT-interaction bug already being chased in this
repo, not a server config gap. The PoW question in §3 is the one place a server-visible policy
(the queue thresholds) could, in principle, treat an under-tested Arti client worse than a
well-worn C-tor client — but only once real load appears, and only if `hs-pow-full`'s solver turns
out not to work, which is unverified in either direction.

---

## 5. The relay service itself

```
● stiq-relay.service — active 4 days (since Jul 23), PID 218839, 147.3M/512M-768M memory
● stiq-organizer.service — active 3 days (since Jul 23), PID 225306 (node), 51.8M memory
```

Both healthy. Loopback NIP-11 (`curl -H 'Accept: application/nostr+json' http://127.0.0.1:3334/`)
confirms `"software":"https://github.com/fiatjaf/khatru"` — the "likely khatru-based" guess in the
brief is correct — plus `supported_nips: [1,11,40,42,70,86,29,53,9,45,77]` and the expected
membership-gate enforcement flags (`blind_required: true`, `space_tokens_required: true`,
`read_auth_required: false`, `content_encryption: false`, `enroll_pow: 12` matching
`deploy/README.md`'s "must stay 12" note, `pow_difficulty: 20` matching its documented default).
The relay's own diagnostics port (`127.0.0.1:6060`, loopback-only) returned `401` with no token —
fails closed exactly as `relay/deploy/stiq-relay-diagnostics.conf`'s own comment warns it must.
`stiq-organizer`'s log shows normal `token-keys`/`content-epoch` publish cycles against the relay
over loopback, plus one benign mailbox-retry-and-reconnect blip (relay socket closed once, drew
tokens again 5 seconds later) — not a pattern, not repeated in the visible window.

**Does anything in the relay's config assume the old (C-tor) client?** No — and structurally, it
can't. Tor terminates the entire onion-service protocol (descriptor lookup, PoW, introduction,
rendezvous, congestion control) *before* handing the relay process anything at all; what arrives at
`127.0.0.1:3334` is a plain loopback WebSocket connection indistinguishable from any other. Nothing
in `relay/main.go`, khatru, or the NIP-11 response references Tor, a client engine, or connection
provenance in any way. Every Arti-vs-C-tor question in this investigation necessarily lives in the
Tor layer (§2-§4), never in the relay application layer — there is no code path here that *could*
encode an assumption about which Tor client is upstream.

---

## 6. Drift found (repo docs vs. what's actually running)

### 6.1 `relay/deploy/tor_defense_check.sh` has a stale unit name (fixable, low severity)

The script's live-state probe (§7a) hardcodes:
```sh
CLIENT_UNIT="tor@stiq-client"          # line 193 — WITH a hyphen
```
The instance that `deploy/stiq-up.sh` actually creates and that is actually running on this box is
named **`stiqclient`** — no hyphen. Confirmed on both sides:
- `deploy/stiq-up.sh:219`: `TOR_CLIENT_INSTANCE="stiqclient"`, with a comment at line 215 explaining
  *why*: `tor-instance-create`'s name validator rejects any non-alphanumeric character, so
  `"stiq-client"` is an invalid instance name and "was uncreatable" — the hyphenated name was tried
  and abandoned earlier in this script's own history.
- Live on the box: `tor@stiqclient.service` is `active (running)`, `MainPID 135226`, correctly
  holding `127.0.0.1:9050` (confirmed via `ss -ltnp`), correctly *not* the main `tor@default`
  instance (`MainPID 134551`). Querying `tor@stiq-client` (the script's hardcoded name) returns
  `inactive (dead)` — it nominally "exists" only because systemd's `tor@.service` template will
  answer a status query for any instance name, active or not.

**Effect:** running `tor_defense_check.sh` on this box today would hit its own `else` branch —
*"live state: :9050 has a listener (pid(s): 135226) that is neither tor@default (134551) nor an
active tor@stiq-client — cannot attribute it. Investigate by hand."* — a false-positive `SOFT_WARN`
on a configuration that is in fact completely correct (Safe-Browsing's client-only SOCKS instance,
exactly as designed, per `safe_browsing_api_key` being set in the live `config.json`). Not
dangerous (it's a warn, not the hard-fail path), but it defeats the one standing health check this
repo ships for exactly this box's exact configuration.

**Proposed fix (not applied):** change line 193 of `relay/deploy/tor_defense_check.sh` to
`CLIENT_UNIT="tor@stiqclient"`.

### 6.2 An undocumented second Nostr relay is running on the box

`docker ps -a` shows two containers, neither mentioned anywhere in `relay/`, `deploy/`, or
`issuer/`:

| Container | Image | State | Port |
|---|---|---|---|
| `nostr-relay` | `scsibug/nostr-rs-relay:latest` | **Up 3 weeks** | `127.0.0.1:8080→8080/tcp` |
| `stiq-relay-diag-test` | `golang:1.24` (`go test ./...`) | Exited 3 weeks ago | none |

`nostr-relay` is a completely different relay implementation (the well-known Rust `nostr-rs-relay`
project, not STIQ's own khatru/Go relay). It's loopback-only and not forwarded through any onion —
no `HiddenServicePort` anywhere targets `:8080` — so it isn't reachable by members and poses no
direct exposure. But it has been running continuously for three weeks on a box that is memory-tight
(1.6 GiB total RAM, ~100 MiB free / ~748 MiB "available" at the time of this check), consuming
resources for a purpose nothing in this repo documents. `stiq-relay-diag-test` is stopped and holds
no resources — almost certainly a one-off `go test ./...` container run and forgotten. **I did not
stop, restart, or touch either container.** Recommend confirming with whoever runs comparison/
interop testing whether `nostr-relay` is still needed; if not, it's a straightforward cleanup.

### 6.3 "Zero logging" checklist item doesn't hold on this box — but it's an intentional, documented feature

`relay/deploy/README.md`'s verification checklist states, as a MUST: *"No IP / access logs
anywhere — `journalctl -u stiq-relay` is empty (StandardOutput/Error=null)."* On this box it is
**not** empty — it emits a `badger` (embedded KV store) cache-metrics `INFO` line roughly every 5
minutes (hit/miss ratios, eviction counts — no IPs, no content, no per-request data).

This isn't drift-by-accident: `/etc/systemd/system/stiq-relay.service.d/diagnostics.conf` is live
and matches the repo's own reference file (`relay/deploy/stiq-relay-diagnostics.conf`) line for
line, including the one part that file explicitly warns must not be left as a placeholder
(`STIQ_RELAY_DIAGNOSTICS_TOKEN` — confirmed set to a real generated value, not the placeholder text;
a `.bak` copy of the drop-in *without* the token, timestamped earlier, shows it was filled in after
initial deployment, exactly as instructed). Enabling `STIQ_RELAY_DIAGNOSTICS=1` deliberately flips
`StandardOutput`/`StandardError` from `null` to `journal` as a side effect. **The only actual gap is
that `relay/deploy/README.md`'s checklist doesn't carve out an exception for when this optional
mode is on** — worth a one-line doc update, not a security concern.

### 6.4 `stiq-ssh` onion has no client-auth key, unlike its two siblings

`stiq-relay` and `stiq-dashboard` both have a populated `authorized_clients/*.auth` file.
`stiq-ssh`'s `authorized_clients/` directory exists but is **empty** — its descriptor is therefore
publicly resolvable by anyone who obtains the address (reaching it still requires the real SSH
keypair, so this is not an open door, only a reduced defense-in-depth layer relative to the pattern
used everywhere else on this box). Plausibly intentional — a recovery path arguably shouldn't
depend on a second out-of-band secret — but flagging the asymmetry since nothing in the repo states
this choice explicitly.

---

## What I could not verify

- **External reachability of any of the three onion descriptors right now** — needs a second Tor
  client at a different vantage point; this SSH session runs commands *on* the relay host itself
  and can't originate an independent onion connection. The repo's own checklist names this same
  limitation.
- **Whether `hs-pow-full` actually produces a working Equi-X solution against this relay's live
  PoW parameters under real queue load.** No test anywhere in this repo (device or otherwise)
  exercises a loaded queue — see §3. This is the highest-value thing to close next.
- **Whether `arti-client` 0.28.0 specifically has a mature or an early/incomplete implementation
  of `hs-pow-full`** — no source-level evidence found either way in any of today's research docs.
- **Root cause of the bridge-onion `Failed to obtain hidden service circuit` failure** (§4) — under
  active client-side investigation per `HANDOFF_ARTI_HARDENING_AND_REFRESH_2026-07-27.md`, not
  something resolvable from the server, and not re-diagnosed here.
- **Tor's compiled-in default values** for `HiddenServiceEnableIntroDoSRatePerSec`/`BurstPerSec` on
  the `stiq-dashboard` onion (it doesn't override them, unlike `stiq-relay`) — confirmed via `man
  tor` that both options exist and apply, but didn't extract the literal default numbers from the
  (truncated) manpage text. Not load-bearing: the relay onion, the one member traffic actually
  uses, sets both explicitly.
- **Whether the `nostr-rs-relay` docker container (§6.2) serves any actual purpose** — I only
  confirmed its presence and non-exposure, not its origin or intent.

---

## Server state at time of check

Ubuntu 22.04.5 LTS, kernel `5.15.0-179-generic`, uptime 22 days, disk 26% used (28G free of 40G),
RAM tight but not alarming (1.6 GiB total). No reboot pending. No destructive or write commands
were run at any point in this investigation — every command used was a read (`cat`, `ls`,
`systemctl status`, `ss`, `ps`, `docker ps`, `journalctl`, `tor --version`/`--list-modules`/
`--verify-config`, one loopback `curl`, and `man tor`).
