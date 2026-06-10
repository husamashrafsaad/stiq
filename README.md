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
| [`proto/`](proto/) | Protocol notes: event kinds and NIP usage shared by client and relay. | — |
| [`docs/`](docs/) | Architecture Decision Records (ADRs) and design docs. | — |
| [`PLAN.md`](PLAN.md) | Master specification, mandates, and step plan. | — |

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
npm install
npm run typecheck   # tsc --noEmit
npm run lint        # eslint
npm test            # jest
npm run android     # or: npm run ios   (needs platform toolchain)
```

## Status

Step 1 (framework decision + scaffold) in progress. Nothing is production-ready yet.
