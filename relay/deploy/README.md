# relay/deploy — Tor hidden service deployment (PLAN.md Step 3)

> **For a turnkey setup use [`deploy/stiq-up.sh`](../../deploy/)** — it builds the relay,
> brings up this hidden service, and co-locates the organizer dashboard in one command. The
> reference material below (torrc, hardened unit, firewall, on-box verification checklist) is
> what that installer wires up, and remains the source of truth for the Tor/firewall hardening.

Fronts the relay as a Tor v3 `.onion`, denies all clearnet ingress, and disables all
logging. The relay process itself binds loopback only and knows nothing about Tor.

```
                 Tor network
                     │
        onion:80  ───┤  (descriptor published by tor daemon)
                     ▼
   tor ──HiddenServicePort──► 127.0.0.1:3334 (stiq-relay, loopback only)
```

## Files

| File | Purpose |
|---|---|
| `torrc` | Tor v3 hidden-service config; zero logging; intro-point DoS defense. |
| `stiq-relay.service` | Hardened systemd unit; runs unprivileged; discards all output. |
| `firewall-nftables.sh` | Drops all inbound except loopback + established. |

## Deploy procedure (Debian/Ubuntu target)

```sh
# 1. Build the relay (static, on a build host with Go 1.24+):
cd relay && CGO_ENABLED=0 go build -o stiq-relay .

# 2. Create the config from the example and fill in allowed_pubkeys + a data dir:
cp config.example.json config.json
#   set "data_dir": "/var/lib/stiq-relay/data" for persistence.

# 3. Install the relay + systemd unit (see header of stiq-relay.service for the commands),
#    then start it. It binds 127.0.0.1:3334 only.
sudo systemctl enable --now stiq-relay

# 4. Install Tor and the hidden-service config:
sudo apt install tor
sudo cp deploy/torrc /etc/tor/torrc       # or merge into the existing torrc
sudo systemctl restart tor

# 5. Read the generated onion address (the ONLY way to reach the relay):
sudo cat /var/lib/tor/stiq-relay/hostname  # -> xxxx…xxxx.onion

# 6. Lock down the firewall (defense in depth on top of loopback binding):
sudo ./deploy/firewall-nftables.sh
```

The `.onion` from step 5 is what the admin embeds in the onboarding QR (Step 6), as
`ws://<onion>` (Tor maps onion port 80 → the relay).

## Verification checklist (MUST run on the deploy box)

These checks need a live Tor process and external vantage points, so they cannot be run
in CI or on a dev workstation. The relay's loopback-only binding and persistence ARE
covered by `go test ./...`; the items below close out the rest of the Step 3 exit
criterion.

- [ ] **Reachable only via `.onion`** — from another host with Tor:
      `torsocks websocat ws://<onion>/` connects; a Nostr `REQ` returns events.
- [ ] **No clearnet exposure** — from a different machine on the internet/LAN:
      `nmap -Pn <server-public-ip>` shows the relay port closed/filtered (no 3334, no 80).
- [ ] **Relay binds loopback only** — on the box: `ss -ltnp | grep stiq-relay` shows
      only `127.0.0.1:3334` (never `0.0.0.0` or a public IP). The process also refuses to
      start on a non-loopback bind (enforced by `config.LoopbackOnly`).
- [ ] **No IP / access logs anywhere** —
      `journalctl -u stiq-relay` is empty (StandardOutput/Error=null);
      `journalctl -u tor` shows no connection/IP lines; `/var/lib/tor` has no access log;
      `grep -r <any-test-ip> /var/log` finds nothing.
- [ ] **Persistence** — restart `stiq-relay`; previously stored events are still served
      (requires `data_dir` set).

## Notes

- **Pluggable transports (obfs4 / Snowflake)** are a *client* concern (PLAN.md Step 4):
  they disguise the user's Tor traffic. The hidden service is reached through the Tor
  network normally and needs no bridge config of its own.
- **v3 client authorization** (commented in `torrc`) can restrict who may even resolve the
  onion. Revisit during onboarding (Step 6); it adds an out-of-band key per user.
- Never commit `config.json`, `/var/lib/tor/stiq-relay/hs_ed25519_secret_key`, or the
  `hostname` file. They are git-ignored.
