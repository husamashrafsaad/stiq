# client/

React Native (TypeScript) mobile app. See [ADR 0001](../docs/adr/0001-frontend-framework.md)
for the framework decision and [PLAN.md](../PLAN.md) for the full plan.

## What exists today (Steps 1, 4–12)

An offline-gated shell, the Tor transport layer, the Nostr relay/cache layer, unlinkable
membership onboarding, hardware-backed key/credential storage, moderation (events + filter),
auto-lock + dual PIN + duress wipe, and the Reddit-style feed + tagged composer:

- `App.tsx` — bootstraps Tor on launch and renders its live connection state; never
  attempts clearnet (PLAN.md §3.2).
- `src/connection.ts` — the connection state machine the UI renders against.
- `src/config.ts` — static config and hard invariants (`ALLOW_CLEARNET_FALLBACK = false`,
  60s auto-lock, moderator-npub slot).
- `src/tor/` — the transport layer:
  - `TorManager.ts` — single transport authority; bootstraps Tor over a bridge, tracks
    state, exposes the SOCKS proxy only while connected, and **never falls back to
    clearnet** (`requireTorTransport` is the one chokepoint). Force-fail → offline.
  - `bridges.ts` — obfs4 default + Snowflake toggle; builds the torrc `Bridge` lines.
  - `backend.ts` / `nativeBackend.ts` — the native module contract (`StiqTor`).
  - `backend.fake.ts` — scripted/unavailable backends for tests and the
    no-native-module case.
- `src/nostr/` — the relay/cache layer:
  - `RelayClient.ts` — subscribes over Tor, validates signatures, dedupes, caches, and
    serves the feed from cache (renders offline). Pipeline: kind filter → verify → dedupe
    → store → notify.
  - `protocol.ts` — NIP-01 REQ/EVENT/EOSE/OK framing (pure, tested).
  - `store.ts` — `EventStore` interface + in-memory cache; `sqliteStore.ts` is the
    persistent (native) implementation of the same interface.
  - `torSocket.ts` — the one place a relay connection is made; gated on
    `requireTorTransport` and refuses non-`.onion` URLs (native socket seam).
- `src/onboarding/` — anonymous, unlinkable membership (PLAN.md §3.3):
  - `community.ts` — parse the non-secret bootstrap QR (`onion` + issuer key).
  - `enrollment.ts` — generates the key **on-device**, runs the two-way blind-credential
    exchange, and builds the kind-9011 binding event. Organizers never see the npub.
  - `blindrsa.ts` — `BlindRsaClient` seam (`@cloudflare/blindrsa-ts` in prod; mock in tests).
  - `session.ts` — `SessionManager` holds the result; `clear()` scrubs it (Step 11 duress).
  See `onboarding/README.md`.
- `src/keys/` — hardware-backed key storage:
  - `keystore.ts` — `SecureKeyStore`/`KeyStore` over a `SecureStorage`; signs and exposes
    the public key but has **no export path**; scrubs the in-memory key after each sign.
  - `identity.ts` — `Identity` wraps the keystore + bound relay + membership credential;
    `reset()` is the duress hook (Step 11).
  - `nativeKeystore.ts` — `createSecureStorage()` returns the native hardware store or
    **fails closed**. See `keys/README.md` for the secp256k1-vs-Secure-Enclave design.
- `src/moderation/` — moderation (PLAN.md §3.4): `moderators.ts` (hardcoded
  `MODERATOR_NPUBS` + `isModerator`); `report.ts` (`removePost` signs a NIP-56 kind-1984
  report via the keystore); `filter.ts` (`buildModeratedFeed` splits the cache into the
  visible feed and the Moderation Log with attribution). Tabbed UI lands with the feed (Step 12).
- `src/app/` — navigation shell: `route.ts` (screen selection), `AppShell.tsx`, and screens
  (`OnboardingScreen`, `LockScreen`, `MainScreen` with Feed/Moderation-Log tabs + composer).
- `src/feed/` — Reddit-style feed (PLAN.md §2): `tags.ts`/`compose.ts` (build + sign tagged
  kind-1 posts), `feed.ts` (`buildFeed` view-model), `publisher.ts` (sign → publish over the
  relay), and RN `components/` (`PostCard`, `FeedList`, `Composer`).
- `src/dm/` — encrypted DMs (PLAN.md §3): `dm.ts` (NIP-17 seal/open, metadata hidden),
  `nip13.ts` (PoW miner for the relay gate), `conversations.ts` (inbox grouping), and
  `components/` (`InboxList`, `ConversationView`). See `dm/README.md`.
- `src/lock/` — app lock (PLAN.md §3.5): `autolock.ts` (60s inactivity lock); `pin.ts`
  (dual-PIN vault); `duress.ts` (`performDuressWipe` irrecoverably clears key/credential/
  PINs/cache/session); `controller.ts` (routes PIN entry; duress unlock is indistinguishable
  from a normal one).
- `src/util/onion.ts`, `src/util/hex.ts`, `src/util/base64.ts`, `src/util/random.ts` —
  shared helpers.
- `native/` — iOS/Android native module scaffolding to complete on a machine with the
  platform toolchains (see `native/README.md`).

Everything else (feed UI, tags, votes, comments, moderation, DMs, duress wipe) arrives in
later steps.

## Commands

```sh
npm install
npm run typecheck   # tsc --noEmit
npm run lint        # eslint
npm test            # jest
npm run start       # Metro bundler
npm run android     # needs Android SDK
npm run ios         # needs Xcode (macOS)
```

## Native projects

The `android/` and `ios/` native folders are generated by the React Native CLI
(`npx @react-native-community/cli init`) on a machine with the platform toolchains.
They are intentionally not checked in at the scaffold stage; generate them before the
first device build (PLAN.md Step 4, where the bundled Tor native module is added).
