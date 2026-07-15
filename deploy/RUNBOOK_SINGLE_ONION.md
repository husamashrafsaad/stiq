# Runbook: flipping the production relay to single-onion mode

**Audience:** the operator, running this BY HAND over SSH on the production box
(`root@43.98.175.213`, `id_stiq` key). Nothing in this document was executed by the agent that
wrote it — there is no SSH access from that environment, and none was attempted. Everything below
is a procedure for a human to run and read the output of.

**What this changes:** `deploy/stiq-up.sh` now defaults to `RELAY_SINGLE_ONION=1` — Tor's official
"single onion service" mode (`HiddenServiceNonAnonymousMode 1` + `HiddenServiceSingleHopMode 1` +
`SocksPort 0`, written as `/etc/tor/torrc.d/stiq-base.conf`) on the box's ONE tor process, which
fronts all three of this deployment's onions (relay, dashboard, and the SSH-recovery onion if one
was added). It trims the server's own 3-hop path to its rendezvous point down to a single hop —
faster, steadier first-connect for every member — **without changing how clients reach the
service**: from a client's perspective it is still a completely normal v3 `.onion`, resolved and
connected the completely normal (3-hop, anonymous) way. Only the server's own circuit anonymity
toward the rendezvous point is traded away, which this deployment considers acceptable (the box's
location/operator was never actually hidden — rented hosting, SSH access, a billing trail — only
members' connections are meant to stay anonymous).

**Why this runbook exists instead of just running `stiq-up.sh`:** this production community
already runs with `RELAY_ONION_AUTH=1` (Tor v3 client authorization — the relay onion's descriptor
publishes encrypted to a shared community key; a device without that key cannot even resolve the
address). **There is no evidence anywhere in this repository that `HiddenServiceSingleHopMode 1`
and `authorized_clients/` client authorization have ever been tested together against a live Tor
daemon.** They are documented as independent Tor features, but "independently documented" is not
the same as "verified compatible in this exact combination, with this exact tor version." Part (a)
below closes that gap with a cheap, disposable, on-box test **before** the real relay onion's
config changes at all. If it fails, the flip is aborted — client authorization is the
non-negotiable feature here (it is what makes the community's `.onion` unresolvable to anyone
without a join code); single-onion is the one that gets rolled back, never the other way around.

---

## Before you start

- SSH in: `ssh -i <path-to-id_stiq> root@43.98.175.213`
- Confirm you're looking at the right box and the right repo checkout:
  ```sh
  hostname; cat /var/lib/tor/stiq-relay/hostname; grep -c HiddenServiceDir /etc/tor/torrc.d/*.conf
  cd /path/to/stiq-checkout && git log -1 --oneline   # should include this W4 single-onion change
  ```
- Confirm today's actual tor version — the compat gate and the flip both depend on it:
  ```sh
  tor --version
  tor --list-modules | grep -i pow
  ```
- Sanity-check what's currently dialing the Tor SOCKS port, BEFORE anything changes. This matters
  because `RELAY_SINGLE_ONION=1` sets `SocksPort 0` on the main tor instance — if something OTHER
  than the known `STIQ_TOR_SOCKS` (Safe-Browsing, `relay/main.go`) consumer is quietly using
  `127.0.0.1:9050` today, the flip will silently break it and this grep is the only way you'll
  find out ahead of time instead of after:
  ```sh
  ss -ltnp | grep :9050                       # what's currently LISTENING on the socks port
  lsof -i :9050 2>/dev/null                    # anything currently connected through it
  grep -rl 'STIQ_TOR_SOCKS\|127.0.0.1:9050\|socks5h://127.0.0.1:9050' /etc/systemd/system/ /opt/stiq 2>/dev/null
  systemctl status stiq-relay --no-pager | grep -i env    # is SAFE_BROWSING_API_KEY set here?
  cat /etc/stiq-relay/config.json | python3 -c "import json,sys; print(bool(json.load(sys.stdin).get('safe_browsing_api_key')))"
  ```
  Write down what you find. You'll compare against it in the rollback section.

---

## Part (a) — client-auth × single-onion compatibility gate (THROWAWAY, do this first)

Goal: prove, on THIS box's actual tor binary, that a hidden service can run
`HiddenServiceNonAnonymousMode 1` + `HiddenServiceSingleHopMode 1` **together with**
`authorized_clients/` client authorization, and that the auth semantics still hold — a
key-holding client connects, a keyless client cannot. Do this entirely in a scratch directory; it
never touches the real relay's config, keys, or running tor process's HS state until you're
satisfied.

### a.1 — Stand up a throwaway single-onion + client-auth hidden service

```sh
# A fresh, disposable HS dir — NOT /var/lib/tor/stiq-relay.
install -d -o debian-tor -g debian-tor -m 0700 /var/lib/tor/gate-test
install -d -o debian-tor -g debian-tor -m 0700 /var/lib/tor/gate-test/authorized_clients

# Mint a throwaway x25519 client-auth keypair (same recipe stiq-up.sh uses).
openssl genpkey -algorithm x25519 -out /tmp/gate-test-client.pem
PRIV_B32="$(openssl pkey -in /tmp/gate-test-client.pem -outform DER | tail -c 32 | base32 | tr -d '=')"
PUB_B32="$(openssl pkey -in /tmp/gate-test-client.pem -pubout -outform DER | tail -c 32 | base32 | tr -d '=')"
echo "priv=$PRIV_B32"
echo "pub=$PUB_B32"

printf 'descriptor:x25519:%s\n' "$PUB_B32" > /var/lib/tor/gate-test/authorized_clients/gate.auth
chown debian-tor:debian-tor /var/lib/tor/gate-test/authorized_clients/gate.auth
chmod 600 /var/lib/tor/gate-test/authorized_clients/gate.auth

# A trivial loopback listener to front (netcat, so success/failure is unambiguous).
nohup nc -lk -p 18080 127.0.0.1 >/tmp/gate-test-nc.log 2>&1 &
echo $! > /tmp/gate-test-nc.pid

cat > /etc/tor/torrc.d/zzz-gate-test.conf <<'EOF'
# THROWAWAY — compatibility gate only. Remove after Part (a), before Part (b).
SocksPort 0
HiddenServiceNonAnonymousMode 1
HiddenServiceSingleHopMode 1
HiddenServiceDir /var/lib/tor/gate-test/
HiddenServiceVersion 3
HiddenServicePort 80 127.0.0.1:18080
EOF
chown debian-tor:debian-tor /etc/tor/torrc.d/zzz-gate-test.conf
```

### a.2 — Does tor even accept this combination?

```sh
tor --verify-config
```

- **If this FAILS** (non-zero exit, or any error mentioning `SingleHopMode`,
  `NonAnonymousMode`, `ClientAuth`, or the HS dir): **STOP HERE.** This is the answer the gate
  exists to catch. Tear down the throwaway files (Part a.4), do **not** proceed to Part (b), and
  fall back to `sudo bash deploy/stiq-up.sh --no-single-onion` for the real flip (or simply never
  run the single-onion flip at all — the box stays on whatever mode it's already running).
  Record the exact tor version and error text before you tear down, in case it's worth a report
  upstream to the Tor Project (this would be a legitimately interesting finding — the two features
  are documented independently but evidently not jointly).
- **If this PASSES**, continue.

```sh
systemctl reload tor@default   # or: systemctl restart tor@default if reload doesn't pick up new HS dirs
sleep 5
cat /var/lib/tor/gate-test/hostname   # should print a fresh throwaway .onion
GATE_ONION="$(cat /var/lib/tor/gate-test/hostname)"
echo "$GATE_ONION"
```

If `hostname` never appears after ~15s, check `journalctl -u tor@default -n 80` for the reason
(same failure class as a2, just discovered slightly later — the config validated but the HS
itself didn't come up).

### a.3 — Prove client-auth still gates access under single-onion

From a **separate** machine (or Tor Browser on your own laptop — do not test from the same box):

1. **Keyless attempt (expect: cannot even resolve).**
   ```sh
   torsocks curl -m 20 -sv http://$GATE_ONION/ 2>&1 | tail -20
   ```
   Expected: a rendezvous/descriptor-fetch failure (no client-auth key means tor can't even
   decrypt the published descriptor). Confirms the onion is NOT accidentally public.

2. **Key-holding attempt (expect: connects).** Add the throwaway private key to your test
   client's `ClientOnionAuthDir` (a file named e.g. `gate.auth_private` containing
   `<GATE_ONION-without-suffix>:descriptor:x25519:<PRIV_B32 from a.1>`), or paste it into Tor
   Browser when it prompts on first visit to `http://$GATE_ONION/`. Then:
   ```sh
   torsocks curl -m 20 -sv http://$GATE_ONION/ 2>&1 | tail -20
   ```
   Since the backend is a bare `nc -lk`, a real HTTP response isn't expected — but you ARE looking
   for a successful **rendezvous** (TCP connect through the onion, no descriptor/auth error), and
   `/tmp/gate-test-nc.log` on the box should show the incoming bytes. That's the proof: the
   authorized client reached the single-hop service; the unauthorized one could not.

**Gate result:**
- Both checks behave as expected → client-auth and single-onion are compatible on this tor
  version, on this box. Proceed to Part (b).
- Either check behaves unexpectedly (keyless client connects anyway, or the key-holding client
  is ALSO refused) → **STOP. Do not flip the real relay.** This is exactly the ambiguous-safety
  case the gate exists to catch; treat it the same as an outright `--verify-config` failure above.

### a.4 — Tear down the throwaway service (always do this, pass or fail)

```sh
kill "$(cat /tmp/gate-test-nc.pid)" 2>/dev/null
rm -f /etc/tor/torrc.d/zzz-gate-test.conf
rm -rf /var/lib/tor/gate-test
rm -f /tmp/gate-test-client.pem /tmp/gate-test-nc.log /tmp/gate-test-nc.pid
systemctl reload tor@default
```

Confirm the REAL relay onion is unaffected (it never should have been touched, but confirm):
```sh
cat /var/lib/tor/stiq-relay/hostname   # must be UNCHANGED from what you recorded at the top
```

---

## Part (b) — flip production

Only proceed here if Part (a) passed cleanly.

### b.1 — Baseline latency (BEFORE)

From a dev client machine with Tor already running (NOT this box), measure a handful of cold
rendezvous connects to the real relay onion, current (non-single-onion) mode:

```sh
RELAY_ONION="$(cat_from_your_notes_or_join_code)"   # ws://<relay>.onion
for i in 1 2 3 4 5; do
  /usr/bin/time -f '%e s' torsocks websocat -n1 "ws://$RELAY_ONION/" <<<'["REQ","gate-probe",{"kinds":[0],"limit":1}]' >/dev/null
done 2>&1 | grep ' s$'
```
(Any client-side timing method is fine — websocat, a small script that opens the WS and measures
time-to-first-byte, or the app itself with logging. The point is a comparable BEFORE/AFTER
number, not a rigorous benchmark. Run it 5+ times; onion rendezvous latency has real variance.)

Record the numbers.

### b.2 — Run the installer

```sh
cd /path/to/stiq-checkout
git pull   # or however this box picks up the W4 change
sudo bash deploy/stiq-up.sh
```

`RELAY_SINGLE_ONION` defaults to `1` — no extra flag needed for the flip itself. Watch the output
for:
- `single-onion mode: ENABLED (SocksPort 0, HiddenServiceNonAnonymousMode 1, HiddenServiceSingleHopMode 1).`
- If Safe-Browsing is configured on this box, also watch for the `tor@stiq-client` provisioning
  line — confirm it says `Safe-Browsing SOCKS proxy ready` rather than a warning.
- The final summary's "Single-onion mode" section.

The installer itself calls `systemctl restart` on the tor unit as part of its normal flow — you do
not need a separate manual reload for THIS run. (A separate `systemctl reload tor@default` is only
needed if you hand-edit `/etc/tor/torrc.d/*.conf` outside the installer afterward.)

### b.3 — Verify

```sh
# .onion unchanged (this is the load-bearing check — everyone's saved join codes/links depend on it)
diff <(cat /var/lib/tor/stiq-relay/hostname) <(echo "<the address you recorded at the top>")

# tor is healthy and single-onion is actually live
bash relay/deploy/tor_defense_check.sh
#   expect: SINGLE_ONION_MODE=on, RELAY_ONION_DESCRIPTOR=published, VERIFY_CONFIG=ok

# all three onions still present/published (relay always; dashboard if DASHBOARD_ONION=1;
# SSH-recovery if you added one)
for d in stiq-relay stiq-dashboard stiq-ssh; do
  [[ -d "/var/lib/tor/$d" ]] && echo "$d: $(cat /var/lib/tor/$d/hostname 2>/dev/null || echo MISSING)"
done
```

**v4 join codes still gate access** — from a device/app build that already holds a valid v4 code
for this community, confirm it can still enroll/connect. From a device that does NOT hold the
auth key, confirm it still cannot resolve the onion at all (same shape of test as a.3, against the
REAL relay onion this time). This is the check that actually matters for members — Part (a) only
proved the mechanism works in isolation; this proves it still works with the real onion's real
`authorized_clients/community.auth` and the real v4-code-embedded key.

**Dashboard onion reachable** (if `DASHBOARD_ONION=1`): open `http://<dashboard>.onion` in Tor
Browser with the existing access card's auth key — should behave exactly as before.

**SSH-recovery onion reachable** (if one exists on this box):
```sh
torsocks ssh -o ProxyCommand='true' ...   # or your usual SSH-over-Tor recovery invocation
```

### b.4 — Latency (AFTER)

Repeat the exact b.1 measurement from the same dev client, same network conditions as close as
practical:

```sh
for i in 1 2 3 4 5; do
  /usr/bin/time -f '%e s' torsocks websocat -n1 "ws://$RELAY_ONION/" <<<'["REQ","gate-probe",{"kinds":[0],"limit":1}]' >/dev/null
done 2>&1 | grep ' s$'
```

Compare before/after. Single-onion mode removes one full circuit build from the server's side of
the rendezvous, so the expectation is a real (if modest — client-side circuit build still
dominates) improvement in cold-connect latency and a reduction in variance. If you see NO
improvement or a regression, that's worth investigating before calling this done (check
`journalctl -u tor@default` for anything unusual, confirm `SINGLE_ONION_MODE=on` really did take
effect, re-run `tor_defense_check.sh`).

---

## Part (c) — rollback

Single-onion mode is a pure drop-in — rollback never touches the onion key, membership state, or
any other config.

```sh
sudo bash deploy/stiq-up.sh --no-single-onion
# equivalent to, if you need to do it by hand:
#   rm -f /etc/tor/torrc.d/stiq-base.conf
#   systemctl reload tor@default   # or restart if reload doesn't seem to take
```

Verify:
```sh
cat /var/lib/tor/stiq-relay/hostname     # UNCHANGED — same address as before the whole exercise
bash relay/deploy/tor_defense_check.sh   # expect SINGLE_ONION_MODE=off
```

Zero data loss: the onion secret key was never touched by any of this (single-onion mode never
writes to `hs_ed25519_secret_key`), membership/roster state lives in the relay's own data dir and
is untouched by tor config changes, and `authorized_clients/community.auth` is unaffected (it's
managed by `RELAY_ONION_AUTH`, an entirely separate flag).

If you provisioned the `tor@stiq-client` Safe-Browsing SOCKS instance during the flip:
`stiq-up.sh --no-single-onion` already stops and disables `tor@stiq-client` automatically as part
of the same run (it's tied to single-onion's on/off state) — you'll see
`stiq-client tor instance no longer needed — stopped.` in the output. It leaves the instance's
files (`/etc/tor/instances/stiq-client`, `/var/lib/tor-instances/stiq-client`) in place, which is
harmless (an isolated, HS-less client instance with no security surface of its own) — remove them
by hand only if you want the disk fully clean:
```sh
rm -rf /etc/tor/instances/stiq-client /var/lib/tor-instances/stiq-client
```

Finally, re-run the "what's dialing 9050" grep from the **Before you start** section and diff it
against what you recorded then — confirm nothing changed that you didn't expect.
