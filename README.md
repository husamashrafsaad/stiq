# stiq

Encrypted, anonymous, append-only community platform built on **Nostr over Tor v3 hidden
services**, with a Reddit-style mobile client (Android shipping, iOS on the simulator) and
encrypted direct messages.

> No proprietary cryptography or routing. Everything maps to vetted open standards.
> See [PLAN.md](PLAN.md) for the specification and the standing mandates.

## Repository layout

| Path | Purpose |
|---|---|
| [`client/`](client/) | React Native (TypeScript) mobile app — feed, spaces, votes, comments, DMs, bundled Tor. |
| [`relay/`](relay/) | Go Nostr relay (khatru + Badger): blind-credential admission, Tor-only, zero-logging. |
| [`issuer/`](issuer/) | Organizer dashboard (`node organizer-server.mjs`) — invites, blind signing, moderator roster, limits. |
| [`deploy/`](deploy/) | **One-command community installer** (`deploy/stiq-up.sh`) — relay + dashboard, co-located. |
| [`proto/`](proto/) | Protocol notes: event kinds and NIP usage shared by client and relay. |
| [`docs/`](docs/) | Architecture Decision Records and design docs. |
| [`PLAN.md`](PLAN.md) | Specification, architecture mandates, build record. |
| [`BUILDING.md`](BUILDING.md) | How to build each component — **read before your first client build**. |
| [`WHITELABEL.md`](WHITELABEL.md) | Rebranding: which `stiq` strings are branding and which are wire protocol. |

## Hosting a community (plug-and-play)

Stand up a community on a fresh Debian/Ubuntu server with one command — it provisions the
membership-gated relay **and** the organizer dashboard together, generating every key on the
box:

```sh
sudo COMMUNITY="Riverside Mutual Aid" bash deploy/stiq-up.sh
```

The relay and dashboard are **co-located by design**: the dashboard binds loopback and is
reachable only over its client-authorized onion or an SSH tunnel — and whoever can reach the
host already holds the issuer key, organizer key, and onion key. Dashboard access therefore *is*
full community access, with no weaker remote admin surface to mislead you. See
[`deploy/README.md`](deploy/README.md) for the runbook and threat model.

**The client needs no per-community build.** The relay address and issuer public key travel in
the join code, so one APK joins any community (PLAN.md §3.3).

## Security mandates (summary — full text in PLAN.md §3)

- **Relay:** Tor v3 `.onion` only, no clearnet, zero IP logging; writes admitted by a valid,
  unspent blind credential — the relay learns that *a* member may write, never *which*.
- **Client:** bundled Tor with a transport ladder, no clearnet fallback, no telemetry (enforced
  in CI), SQLCipher cache siloed per community.
- **Identity:** join-code onboarding; `nsec` and credential in a hardware-backed keystore,
  non-exportable — no seed phrase, no backup.
- **Authorship:** posts, votes, and comments ride one-time blind-signed credentials.
- **Moderation:** advisory by design — see below.
- **Device compromise:** auto-lock; duress PIN that irrecoverably wipes key and cache.

### Moderation is advisory — by design

Because the relay cannot tell whose event is whose, it **cannot enforce a ban**. Hides, bans, and
reports are advisories that conforming clients honor; a modified client can ignore them. Moderation
constrains what members *see*, not what the relay *accepts*. Communities needing enforced expulsion
rotate the community credential, which the dashboard supports.

## Building

```sh
cd client
npm ci              # NOT `npm install` — see BUILDING.md
npm run verify-deps # dependency guard; must exit 0
npm run typecheck && npm run lint && npm test
npm run android     # needs Android SDK + JDK 17
```

```sh
cd relay
go build ./... && go vet ./... && go test ./...
```

> **[BUILDING.md](BUILDING.md) is not optional reading.** A bare `npm install` can hoist a
> dependency that makes the app build cleanly and then fail to enrol anyone at runtime, and the
> APK signing key is a decision you cannot revisit after the first build ships.

## Status

The original 21-step plan is complete and most of the product was built after it (PLAN.md §5).
Android ships to real communities at `versionName 1.4` / `versionCode 5`.

**iOS is not shippable yet.** It compiles in Release and runs on the simulator, and four of its
five native modules (`StiqKeystore`, `StiqPow`, `StiqSocket`, `StiqWorkManager`, `StiqTor`) are
functional with the bundled-Tor seam device-gated — but the project carries no signing team and
the CI `xcodebuild` job is failing. See [client/ios/README.md](client/ios/README.md).
