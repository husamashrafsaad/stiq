# HANDOFF — relay "crash" investigation + reliability overhaul (2026-07-28)

## What actually happened (root cause)

**The relay never crashed.** `stiq-relay` (the Go process) has run uninterrupted since
Jul 23 (`NRestarts=0`, memory 153M/768M cap, no OOM anywhere in the kernel log). What died
was **onion reachability**: `tor@default` — the daemon fronting the relay onion — silently
stopped serving the hidden service while staying `active (running)` in systemd.

Timeline (server local, CST = UTC+8):

- Client traffic through the onion (visible as periodic badger block-cache reads every
  ~15 min in the relay journal, ~+172 gets per cycle = fleet background sync) ran normally
  until **20:49**, then flatlined → outage onset ≈ **20:35–20:50**.
- The previous session's emergency response restarted `tor@default` at **22:07** and
  **22:24**; the descriptor re-published and the phone confirmed recovery.
- Outage duration ≈ **1.5 h**, ended by a human noticing.

**Why tor degraded internally is unrecoverable evidence**: the live torrc carried
`Log err file /dev/null`, and a torrc `Log` line *replaces* Debian's default
`Log notice syslog` — so tor logged **literally nothing, anywhere, for the 12 days** it
had been running, including the failure window. (The `notices.log` on the box only exists
because the outage responder added `zz-temp-outage-log.conf` mid-incident at 22:07.)
Failure class is the well-known one: v3 onion descriptor/intro-circuit rot that never
self-heals while the daemon stays alive; an instant fix by restart is its signature.
Nothing else on the box moved at 20:35–20:50 (no OOM, disk 26%, clock synced, no package
churn, no NIC events). Contributing risk: 1.6GB VPS with **zero swap** and ~90MB free.

## What was changed (all LIVE on the box, and all codified in `deploy/stiq-up.sh`)

1. **Swap**: 1GB `/swapfile` (fstab-persisted), `vm.swappiness=10`
   (`/etc/sysctl.d/99-stiq-swap.conf`).
2. **Tor logs exist now** — both instances:
   - `torrc.d/stiq-logging.conf`: `Log notice file /var/log/tor/notices.log` + `Log notice
     syslog`; the `/dev/null` line in `/etc/tor/torrc` replaced with a comment.
   - `tor@stiqclient` torrc: `Log err file /dev/null` → `Log notice syslog`.
   - `/etc/logrotate.d/tor` postrotate now reloads `tor@default` (stock Debian reloads the
     dummy `tor` master — after one rotation tor would write to a deleted inode forever).
3. **The box can finally prove its own onion reachable** (this was the "local curl probes
   BLIND" gap): `tor@stiqclient` got `ClientOnionAuthDir
   /var/lib/tor-instances/stiqclient/onion-auth/` with `stiq-relay.auth_private` built from
   the **existing shared community x25519 key** (`/opt/stiq/organizer/relay_auth/
   community_priv.pem` — derived pubkey verified byte-identical to
   `authorized_clients/community.auth`, so `authorized_clients/` was never touched).
   Warm end-to-end probe: **HTTP 404 in ~1s**; cold (right after a client-instance
   restart): up to ~40s.
4. **stiq-watchdog** (`/usr/local/bin/stiq-watchdog.sh` + oneshot service + 2-min timer):
   - Probe 1: local `GET 127.0.0.1:3334` (any HTTP status = relay alive). 2 strikes →
     `systemctl restart stiq-relay` (10 min cooldown).
   - Probe 2: `GET http://<onion>/` through SOCKS 9050 — the full member path. 2 strikes →
     restart `tor@stiqclient` (maybe the probe path broke, 15 min cooldown); 3 strikes →
     forensics dump (services, conn count, memory, tor notices tail) into
     `/var/log/stiq-watchdog.log`, then restart `tor@default` (20 min cooldown).
   - 180s bootstrap grace after any tor restart; skips the onion probe entirely if no
     9050 listener exists (a missing probe path must never count as an onion failure).
   - Worst-case silent-onion-death now self-heals in **~6–10 min** (was: until a human).
5. **systemd backstops**: `Restart=always` + `RestartSec=3` on `stiq-relay`, `tor@default`,
   `tor@stiqclient`; `WatchdogSec=120` on both tor instances — tor is `Type=notify` and
   **verified** to ping the systemd watchdog (timestamp advances every 60s), so a hung
   event loop gets killed+restarted. `tor@default` was deliberately restarted once
   (04:15 CST Jul 29) to arm this; bootstrap 3s, e2e probe green 30s later.

## Repo changes (branch `claude/relay-watchdog`)

- `relay/deploy/stiq-watchdog.sh|.service|.timer` — canonical copies of the live files.
- `relay/deploy/stiq-relay.service` — `Restart=on-failure` → `always` + `RestartSec=3`.
- `deploy/stiq-up.sh` — swap block; `stiq-logging.conf` + main-torrc scrub + logrotate
  rewrite + `tor@default` reliability drop-in; step 8c reworked (client instance now
  provisioned whenever single-onion is on — it is the watchdog's probe path — with
  `ClientOnionAuthDir` + auth file minted from `RELAY_AUTH_KEY`, reliability drop-in,
  and restart-not-`enable --now` so torrc changes actually apply on re-runs); a
  `--no-single-onion` box gets the auth credential on the main instance via
  `torrc.d/stiq-clientauth.conf` instead; new step 12a installs watchdog + logrotate +
  timer.
- `deploy/README.md` — "Reliability: the reachability watchdog" section.

## Traps for future sessions

- The `tor --verify-config` + defaults-torrc combo fails on the `User` option when run via
  `runuser`; verify with `runuser -u debian-tor -- tor --verify-config -f /etc/tor/torrc`
  (no defaults file), as stiq-up.sh already documents.
- `local a=$1 b=$2; args=(--x "$b")` on ONE `local` line: bash expands all words before
  any assignment lands — under `set -u` this dies "unbound variable". Split declarations.
- The stiqclient instance runs as `_tor-stiqclient` (tor-instance-create convention), NOT
  `debian-tor` — `stat -c '%U'` the data dir instead of assuming.
- Incident forensics land in `/var/log/stiq-watchdog.log`; tor's own history in
  `/var/log/tor/notices.log` (14 daily rotations). If the onion dies again, BOTH will
  finally have evidence.
