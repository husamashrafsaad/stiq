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

The relay **fails closed**: it refuses to start if `allowed_pubkeys` is empty, so a
misconfiguration can never silently expose an open relay.

## Run

```sh
cp config.example.json config.json   # then edit allowed_pubkeys
go run .                             # serves ws://127.0.0.1:3334
```

## Test

```sh
go test ./...
```

- `internal/policy` — unit tests: whitelisted accept, non-whitelisted reject, kind
  filtering, forged-signature reject.
- `internal/relayapp` — integration test: publishes signed events over a **real
  WebSocket** and asserts the OK/blocked responses (the Step 2 exit criterion).

## Deferred to later steps

- **Step 3** — Tor v3 `.onion` fronting; deny all clearnet; disable all access logging
  (no IPs, not even Tor exit nodes); swap in a persistent storage backend.
- **Step 16** — kind `1059` handling for NIP-17 DMs, with NIP-13 proof-of-work
  (recommended) to keep spam cost high without identifying senders.

## Do not commit key material

`.onion` host keys (`hs_ed25519_secret_key`, `hostname`) and any real `config.json` are
git-ignored. Never commit them.
