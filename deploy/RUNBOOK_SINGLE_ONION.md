# Runbook: flipping the production relay to single-onion mode

**Audience:** the operator, running this BY HAND over SSH on the box
(`root@43.98.175.213`, `id_stiq` key).

> ### ⚠️ STATUS: the Part (a) compat gate HAS NOW BEEN RUN — and it PASSED (2026-07-15)
>
> Executed on `43.98.175.213` against **tor 0.4.9.11**, in a fully isolated throwaway instance
> (its own `DataDirectory`/`HiddenServiceDir`/torrc — `/etc/tor/torrc.d`, `tor@default`, and
> `/var/lib/tor/stiq-relay` were never touched, verified untouched afterwards). Results:
>
> | Check | Result |
> |---|---|
> | `tor --verify-config`: single-onion + `authorized_clients/` together | **PASS** — "Configuration was valid" |
> | Keyless client reaching the single-onion service | **CORRECTLY BLOCKED** — `Fail to decrypt descriptor for requested onion address. It is likely requiring client authorization.` |
> | Key-holding client (`ClientOnionAuthDir`) reaching it | **PASS** — `RENDEZVOUS2` received, **HTTP 200**, request logged at the backend |
> | Rollback: same `HiddenServiceDir` relaunched with the mode REMOVED | **PASS** — no refusal, **`.onion` address unchanged** |
>
> **Conclusion: client authorization and single-onion mode are compatible on this box's tor.** The
> repo's central untested assumption is now tested. Two caveats that keep this honest:
> 1. This proves the **mechanism** in isolation. It does **not** prove the real relay onion's real
>    `community.auth` + real v4-code-embedded key still work — that's Part (b.3), still to do.
> 2. The result is bound to **tor 0.4.9.11 on this box**. Re-run the gate on a different box or a
>    different tor version. The procedure below is kept for exactly that.
>
> Worth knowing: `tor --verify-config` emits *"If the HiddenServiceNonAnonymousMode option is
> changed, Tor will refuse to launch hidden services from the same directories"*. Read literally,
> that would make rollback impossible without losing the `.onion`. **Empirically it does not bite
> on 0.4.9.11** — the flip-back was tested end-to-end and the address survived. That warning is
> why the rollback test is in this gate; do not drop it.

Everything below is a procedure to run and read the output of.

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

> #### ⚠️ NEVER run `tor --verify-config` as root — the answer is always "invalid" and means nothing
> Tor validates `HiddenServiceDir` ownership against the **invoking** user. As root, on every box
> this repo has ever provisioned, you get:
> ```
> /var/lib/tor/stiq-dashboard/ is not owned by this user (root, 0) but by debian-tor (115)
> Failed to parse/validate config: Failed to configure rendezvous options.
> [err] Reading config failed
> ```
> …on a config the daemon is running happily. Ask the user the daemon actually runs as:
> ```sh
> runuser -u debian-tor -- tor --verify-config     # the only verdict that means anything
> ```
> Verified live (tor 0.4.9.11): root → exit 1, `debian-tor` → `Configuration was valid`, exit 0,
> same config. This bit `stiq-up.sh` itself for its whole existence — its "fail-safe" fired on
> every run and silently stripped the `HiddenServicePoW*` DoS defenses it had just written, then
> restarted anyway. Fixed (`tor_verify_config()`), but if you are ever debugging tor config on
> these boxes by hand, this will waste an hour of your life first.
- Sanity-check what's currently dialing the Tor SOCKS port, BEFORE anything changes. This matters
  because `RELAY_SINGLE_ONION=1` sets `SocksPort 0` on the main tor instance — if something OTHER
  than the known `STIQ_TOR_SOCKS` (Safe-Browsing, `relay/main.go`) consumer is quietly using
  `127.0.0.1:9050` today, the flip will silently break it and this grep is the only way you'll
  find out ahead of time instead of after:
  ```sh
  ss -ltnp | grep :9050                       # what's currently LISTENING on the socks port
  lsof -i :9050 2>/dev/null                    # anything currently connected through it
  # Search BOTH trees: the organizer is commonly deployed to /opt/stiq-organizer, and grepping only
  # /opt/stiq would silently miss it — the organizer is on this box but outside every automated
  # check, so a 9050 consumer there is exactly the one you'd otherwise discover from user reports.
  # No `2>/dev/null`: a permission error here must be SEEN, not swallowed — a silent failure looks
  # identical to "nothing found", which is the wrong conclusion to draw from this command.
  grep -rl 'STIQ_TOR_SOCKS\|127.0.0.1:9050\|socks5h://127.0.0.1:9050' \
    /etc/systemd/system/ /opt/stiq /opt/stiq-organizer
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

# A trivial loopback listener to front. Use python3's http.server, NOT `nc -lk`: it speaks real
# HTTP, so a success is an unambiguous `200` instead of "some bytes appeared in a log", and it
# survives more than one connection.
setsid nohup python3 -m http.server 18080 --bind 127.0.0.1 >/tmp/gate-test-http.log 2>&1 </dev/null &
echo $! > /tmp/gate-test-http.pid

# VERIFY IT IS ACTUALLY LISTENING before going any further. This is not a formality — when this
# run was first performed, the backend silently died with EADDRINUSE, and every client then failed
# with a SOCKS error that looks EXACTLY like an onion/auth failure. That misreads a PASSING tor as
# a FAILING one, i.e. it fails the gate for the wrong reason and would abort a perfectly good flip.
ss -ltn | grep 127.0.0.1:18080 || { echo "backend NOT up — fix this before trusting any result below"; }
curl -s -o /dev/null -w '%{http_code}\n' -m 5 http://127.0.0.1:18080/   # expect: 200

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

> **Before you conclude "the key-holding client is refused" — run the control.** That verdict aborts
> the flip, so it needs to survive one cheap check: re-run the *same* client against the *same* HS
> with single-onion **off** (drop the two mode lines, same `HiddenServiceDir`, same auth key).
> - Still refused with the mode off ⇒ your **rig** is broken (dead backend, bad key derivation,
>   wrong `.auth_private` format), not tor. Fix the rig and re-run.
> - Works with the mode off but not on ⇒ **that is a real incompatibility.** Abort the flip.
>
> Read tor's own log rather than curl's exit code — curl reports SOCKS errors as a generic proxy
> failure, so a dead backend and a refused descriptor look identical from the outside. The client
> log at `Log info` is unambiguous: `Fail to decrypt descriptor …` = auth genuinely blocked it,
> whereas `Got RENDEZVOUS2 cell` / `rend joined circ` = **auth succeeded** and any failure after
> that point is your backend, not tor. When this gate was first run, that exact distinction was
> the difference between a false "incompatible" and the real answer (compatible).

**Recorded result for this box (2026-07-15, tor 0.4.9.11): PASSED** — keyless blocked with
`Fail to decrypt descriptor`, key-holding client got `HTTP 200` through the single-onion service.
See the STATUS box at the top.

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

> **Already measured on `43.98.175.213` (2026-07-15, pre-flip, standard onion).** Probe = NIP-11
> `GET /` over the relay onion from a client tor holding the **real** `community_priv.pem` (the same
> key material a v4 join code carries; verified to match the live `authorized_clients` entry):
>
> | | result |
> |---|---|
> | auth-holding client, cold first connect | `200` — **6.35 s** |
> | auth-holding client, warm ×4 | `200` — 2.38 / 2.64 / 2.27 / 2.66 s (**median ≈ 2.6 s**) |
> | keyless client | **blocked** — `Fail to decrypt descriptor… likely requiring client authorization` |
>
> So the pre-flip state is confirmed good in both directions: members reach it, non-members can't.
> `deploy/flip-single-onion.sh` re-runs this exact probe after the flip for the comparison.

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

### b.2 — Run the flip

> #### ⚠️ On the current production box, `stiq-up.sh` is the WRONG tool — use the flip script
> `43.98.175.213` is **not maintained by the installer**. It has **no Go toolchain** and **no git
> checkout** (the relay is a cross-compiled binary deployed by hand), and the only `stiq-up.sh` on
> its disk is from `d90a360`, which predates single-onion entirely (`grep -c RELAY_SINGLE_ONION` →
> 0). Running the full installer there would try to build the relay from source and rewrite config
> it doesn't own — a much bigger and riskier action than the flip itself.
>
> ```sh
> sudo bash deploy/flip-single-onion.sh              # b.1 baseline -> flip -> b.3 verify -> b.4 latency
> sudo bash deploy/flip-single-onion.sh --verify-only  # prove current state, change nothing
> ```
> It reproduces stiq-up.sh's step 8/8c exactly, in the same order, and nothing else — and it runs
> Parts b.1–b.4 for you, including the real-key member-reach check below.

On a box the installer **does** maintain, use the installer — it does all of the above plus
everything else that box needs:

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
any other config. The flip-back was tested end-to-end during the compat gate: the `.onion` address
survives it (see the STATUS box at the top).

**Preferred — let the installer do it:**
```sh
sudo bash deploy/stiq-up.sh --no-single-onion
```
This is now the safe path, and it is **remembered**: the choice is recorded in
`/var/lib/stiq/single_onion.choice`, so later routine re-runs (plain `sudo bash deploy/stiq-up.sh`)
honour it instead of silently re-flipping single-onion back on. Use `--single-onion` to opt back in.

> #### ⚠️ If you roll back BY HAND, order matters — this is a live foot-gun
> With `stiq-base.conf` removed, the main tor instance reverts to its compiled-in **`SocksPort
> 9050`** default. If `tor@stiq-client` (the Safe-Browsing SOCKS instance, provisioned during the
> flip) is still running, **it still holds 9050** — so tor fails to bind with *Address already in
> use*, and you are left with **every onion on this box down** (relay + dashboard + SSH-recovery).
> Every naive retry fails identically at the same step.
>
> The rule: **acquire-after-release (flipping ON) is safe; release-after-acquire (flipping OFF) is
> not.** Free the port *first*:
> ```sh
> systemctl disable --now tor@stiq-client   # release 9050 BEFORE tor reclaims it
> rm -f /etc/tor/torrc.d/stiq-base.conf
> systemctl restart tor@default
> ```
> Use **`restart`, not `reload`** — a reload does not reliably un-apply `SocksPort` /
> `HiddenServiceSingleHopMode`, so you can end up believing you rolled back while tor is still in
> single-hop mode. `stiq-up.sh` performs this release-then-restart in the correct order for you;
> the hand path is the one where you have to remember it.

Verify:
```sh
cat /var/lib/tor/stiq-relay/hostname     # UNCHANGED — same address as before the whole exercise
bash relay/deploy/tor_defense_check.sh   # expect SINGLE_ONION_MODE=off

# The port actually came back, and on the RIGHT instance. Config saying `SocksPort 9050` proves
# nothing if tor never restarted, and a 9050 held by tor@stiq-client is NOT the rollback working.
ss -ltnp | grep :9050
systemctl show -p MainPID --value tor@default   # the PID above should be THIS one
systemctl is-active tor@default                 # must be `active`, not `failed`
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
