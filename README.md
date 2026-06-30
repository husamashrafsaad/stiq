# stiq

Encrypted, anonymous, append-only community platform built on **Nostr over Tor v3
hidden services**, with a Reddit-style single-community mobile client (Android + iOS)
and encrypted direct messages.

> No proprietary cryptography or routing. Everything maps to vetted open standards.
> See [PLAN.md](PLAN.md) for the full specification and the 17-step build plan.

## Repository layout

| Path | Purpose | Plan step |
|---|---|---|
| [`client/`](client/) | React Native (TypeScript) mobile app — feed, tags, votes, comments, DMs, bundled Tor. | 1, 4–17 |
| [`relay/`](relay/) | Forked Nostr relay with `allowed_pubkeys` whitelist, Tor-only, zero-logging. | 2–3 |
| [`issuer/`](issuer/) | Organizer dashboard (`node organizer-server.mjs`) — invite codes, blind-sign, moderators. | — |
| [`deploy/`](deploy/) | **One-command community installer** (`deploy/stiq-up.sh`) — relay + dashboard, co-located. | — |
| [`proto/`](proto/) | Protocol notes: event kinds and NIP usage shared by client and relay. | — |
| [`docs/`](docs/) | Architecture Decision Records (ADRs) and design docs. | — |
| [`PLAN.md`](PLAN.md) | Master specification, mandates, and step plan. | — |

## Hosting a community (plug-and-play)

Anyone can stand up their own STIQ community on a fresh Debian/Ubuntu server with one
command — it provisions the membership-gated relay **and** the organizer dashboard
together, generating every key on the box:

```sh
sudo COMMUNITY="Riverside Mutual Aid" bash deploy/stiq-up.sh
```

The relay and dashboard are **co-located by design**: the dashboard binds loopback and
is reachable only by SSH-ing into the relay host — where the issuer key, organizer key,
and onion key already live. Dashboard access therefore *is* full community access, with
no weaker remote admin surface to mislead you. See [`deploy/README.md`](deploy/README.md)
for the runbook and the threat model.

## Framework decision

React Native + TypeScript — see [docs/adr/0001-frontend-framework.md](docs/adr/0001-frontend-framework.md).

## Security mandates (summary — full text in PLAN.md §3)

- **Relay:** Tor v3 `.onion` only, no clearnet, zero IP logging, `allowed_pubkeys` whitelist.
- **Client:** bundled Tor + obfs4 bridges, no clearnet fallback, no telemetry, SQLite cache.
- **Identity:** out-of-band QR onboarding; `nsec` in hardware-backed keystore, non-exportable.
- **Moderation:** append-only; client-side filtering of NIP-56 events; transparency log.
- **Device compromise:** 1-minute auto-lock; duress PIN that irrecoverably wipes the key + cache.

## Building the client

> The native device build requires the platform toolchains (Xcode for iOS, Android SDK
> for Android), which are not present in every environment.

```sh
cd client
npm install         # or: npm ci --legacy-peer-deps (react-native-get-random-values peer drift)
npm run typecheck   # tsc --noEmit
npm run lint        # eslint
npm test            # jest
npm run android     # Android (needs Android SDK)
cd ios && pod install && cd ..   # iOS (needs Xcode); then:
npm run ios         # or build Release for the simulator — see client/ios/README.md
```

## Status

All **17 plan steps implemented** at the TS (client) and Go (relay) layers; relay
`go build`/`vet`/`test` green.

Both native apps are built: **Android** (Kotlin native modules) and **iOS** — the iOS app
compiles in Release and runs on the iOS 26.5 simulator, rendering the onboarding flow. Its
five native modules (`StiqKeystore`, `StiqPow`, `StiqSocket`, `StiqWorkManager`, `StiqTor`)
are ported one-for-one from the Android Kotlin modules with identical JS contracts; four are
fully functional on iOS and the bundled-Tor seam is device-gated (see below). The shared
TypeScript app and the `op-sqlite`/SQLCipher cache are common to both platforms.

See **[client/ios/README.md](client/ios/README.md)** for the iOS build,
**[docs/HANDOFF.md](docs/HANDOFF.md)** for the per-platform native-seam status and open
decisions, and [PLAN.md](PLAN.md) for per-step detail.
