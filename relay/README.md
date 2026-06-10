# relay/

Whitelisted Nostr relay — a "dumb" message broker that only verifies signatures and
stores text from pre-authorized keys (PLAN.md §3.1).

## Decision (resolves PLAN.md Step 2 open question)

**Go + [khatru](https://github.com/fiatjaf/khatru)** (fiatjaf's relay framework) rather
than forking and patching `nostr-rs-relay`'s internals. khatru exposes `RejectEvent`
policy hooks, so the `allowed_pubkeys` whitelist is a first-class policy function — the
"middleware" the plan calls for — instead of an invasive fork. Storage uses the
`eventstore` family (in-memory `slicestore` for now).

## Layout

| Path | Purpose |
|---|---|
| `main.go` | Loads config, builds the relay, serves plain WebSocket (localhost only). |
| `internal/policy/whitelist.go` | The two admission rules: signature check + allow list / kind filter. |
| `internal/config/config.go` | Loads `config.json`; accepts `npub…` or hex pubkeys. |
| `internal/relayapp/relay.go` | Wires khatru + policies + storage together. |
| `config.example.json` | Copy to `config.json` and fill in the allow list. |

## Admission rules (applied before storage, in order)

1. **`RequireValidSignature`** — reject any event with a missing/forged signature.
2. **`Whitelist.RejectEvent`** — reject any event whose signer is not on
   `allowed_pubkeys`, or whose kind is not in `allowed_kinds`.

Permitted kinds today: `1` (posts), `7` (votes), `1111` (NIP-22 comments),
`1984` (NIP-56 reports). Kind `1059` (NIP-17 DM gift wrap) is **excluded** pending the
whitelist-vs-NIP-17 decision (PLAN.md §4.1, implemented in Step 16).

The relay **fails closed** in two ways: it refuses to start if `allowed_pubkeys` is empty,
and it refuses to bind a non-loopback interface (`config.LoopbackOnly`), so a
misconfiguration can never silently expose an open or clearnet-reachable relay. The relay
is meant to be reachable **only** through the Tor hidden service in `deploy/`.

## Run

```sh
cp config.example.json config.json   # then edit allowed_pubkeys (+ optional data_dir)
go run .                             # serves ws://127.0.0.1:3334 (loopback only)
```

- Set `"data_dir"` in the config for persistent (badger) storage; empty means in-memory.
- The relay writes **no logs** by default (zero-logging, PLAN.md §3.2). Set
  `STIQ_RELAY_DEBUG_LOG=1` for startup diagnostics during development only.

## Deploy as a Tor hidden service

See [`deploy/`](deploy/) for the `torrc`, hardened systemd unit, firewall rules, and the
on-box verification checklist (`.onion`-only reachability, external port scan, no-logs
audit, persistence).

## Test

```sh
go test ./...
```

- `internal/policy` — unit tests: whitelisted accept, non-whitelisted reject, kind
  filtering, forged-signature reject.
- `internal/relayapp` — integration test: publishes signed events over a **real
  WebSocket** and asserts the OK/blocked responses (the Step 2 exit criterion).

## Deferred to later steps

- **Step 16** — kind `1059` handling for NIP-17 DMs, with NIP-13 proof-of-work
  (recommended) to keep spam cost high without identifying senders.

## Do not commit key material

`.onion` host keys (`hs_ed25519_secret_key`, `hostname`) and any real `config.json` are
git-ignored. Never commit them.
