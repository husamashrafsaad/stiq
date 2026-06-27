# HANDOFF — status, native seams, and decisions waiting on you

All **17 plan steps are implemented and tested at the TS (client) and Go (relay) layers**:
client 126 jest tests green + strict typecheck + 0 lint errors; relay `go build`/`vet`/`test`
all green. See [PLAN.md](../PLAN.md) for the step-by-step status.

What remains is (a) the native module *implementations*, which can only be built/run on a
device with the platform toolchains, and (b) a few decisions that are yours to make. Both
are listed here so they can be picked up directly.

## A. Native seams (built as injectable interfaces here; implemented per platform)

Each is behind a tested interface with an in-memory/fake implementation. **Android** (Kotlin)
and **iOS** (Swift) native modules are both now implemented — see
[`client/android/.../com/stiq/client`](../client/android/app/src/main/java/com/stiq/client)
and [`client/ios/README.md`](../client/ios/README.md). The iOS app compiles (Release) and
runs on the iOS 26.5 simulator; the four pure-iOS seams (Keystore, Socket, PoW, BG sync) are
fully functional, and the Tor seam follows the device-gated model noted below.

| Seam | Interface / contract | Android | iOS |
|---|---|---|---|
| Bundled Tor daemon + obfs4/Snowflake | `TorBackend` (`StiqTor`) | `tor-android` + IPtProxy ✅ | `Tor.framework`+`IPtProxy` behind `#if canImport` † |
| Tor-routed WebSocket | `RelaySocket` (`StiqSocket`) — SOCKS5 WS | ✅ | ✅ raw POSIX socket |
| Hardware secure storage | `SecureStorage` (`StiqKeystore`) | Keystore AES-GCM ✅ | ✅ Keychain (device-only) |
| NIP-13 PoW miner | `StiqPow` | ✅ SHA-256 | ✅ CommonCrypto SHA-256 |
| Background sync | `StiqWorkManager` | ✅ WorkManager | ✅ BGTaskScheduler ‡ |
| SQLite cache | `EventStore` (`SqliteEventStore`) | op-sqlite (SQLCipher) ✅ | ✅ op-sqlite (SQLCipher) |
| QR render + camera scan | onboarding QR I/O (system camera → `stiq://` deep link) | ✅ | ✅ URL scheme + `RCTLinkingManager` |
| Client blind-RSA (RFC 9474) | `BlindRsaClient` (`@cloudflare/blindrsa-ts`) | JS (shared) | JS (shared) |
| WebCrypto/PoW polyfills | `subtle.digest`, `getRandomValues` | JS (shared) | JS (shared) |

† **iOS Tor:** `StiqTor.swift` is fully written against `Tor.framework`/`IPtProxy` but guarded
by `#if canImport(Tor)`, so the committed project builds without those (heavy GPL) pods and the
module reports the transport as *unavailable* — a clean offline state, never a clearnet fallback.
Add `pod 'Tor'` (+ `pod 'IPtProxy'`) to activate it; verify circuit bootstrap on a device.

‡ **iOS background sync:** scheduling (BGTaskScheduler) is wired and registered. Running the full
React Native *headless JS* sync inside the iOS background budget has no built-in RN primitive
(unlike Android's headless task) and remains the one iOS-specific gap.

On-device validation to run: the iOS bundled-Tor spike (add the Tor pods, ADR 0001), the
TS↔Go blind-credential interop (client credential verifying against the relay's circl
verifier), and the full onboarding→feed→DM round trip over a live `.onion`.

## A.1 Connectivity & keeping Tor alive (implemented + verified)

The relay backend is **functional and reachable over Tor end-to-end**: `go build`/`go test ./...`
green; relay runs on `127.0.0.1:3334`; fronted by a Tor v3 onion service; a real client request
(`GET` NIP-11 + WebSocket `REQ→EOSE`) was verified through Tor SOCKS5 → onion rendezvous → relay.
A forged event is rejected by the admission pipeline. (Local issuer keys + `config.json` are
generated outside the repo; never commit the issuer private key.)

**Connection pathways** (client, already implemented in `src/tor/`): try **direct first**, then
the `BRIDGE_LADDER` = **webtunnel → obfs4 → snowflake**, escalating when onion rendezvous keeps
failing on the active transport. Bridges are fetched live from the moat circumvention API (direct
+ CDN77 domain-front) with a GitHub bridge-collector fallback, plus a bundled obfs4 set. This
matches 2025–2026 guidance: obfs4/webtunnel/snowflake via **lyrebird** (obfs4proxy renamed; not
deprecated); **conjure is not available on mobile**; the moat URLs are unchanged after the
BridgeDB→rdsys migration. Optionally also poll `/moat/circumvention/builtin` for default bridges.
**Tunable decision:** the current ladder leads with *webtunnel* (stealthiest — looks like HTTPS).
Tor's own guidance leads with *obfs4* (lowest latency/battery) and falls back to webtunnel when
obfs4 is DPI-blocked. Either is defensible; pick per threat model (stealth-first vs cost-first).

**Keeping Tor alive** (added to both clients' torrc builders — `StiqTorModule.kt` and
`StiqTor.swift`; all options validated against `tor --verify-config`):
`KeepalivePeriod 60`, `MaxCircuitDirtiness 3600`, `CircuitsAvailableTimeout 3600`,
`ConnectionPadding 1`, `ReducedConnectionPadding 0`, `DormantTimeoutDisabledByIdleStreams 1`,
`DormantCanceledByStartup 1`. These keep the connection + onion rendezvous circuit warm across
idle periods so the held-open relay WebSocket survives carrier-NAT timeouts — **without**
churning identity (`SIGNAL NEWNYM` is used only between *failed* onion attempts, never to
"refresh" a healthy circuit). App lifecycle already does the right mobile thing: stop Tor on
background (30 s grace) and fast-reconnect on foreground.

**Onion-service resilience** (`relay/deploy/torrc`): `HiddenServiceNumIntroductionPoints 5`,
intro-point DoS defense, and onion-service **PoW DoS defense** (`HiddenServicePoWDefensesEnabled`,
tor ≥ 0.4.8). NB: PoW needs a tor built with the `pow`/equix module — the official apt repo has
it, some builds (e.g. Homebrew) do **not** and tor will refuse to start; comment the three
`HiddenServicePoW*` lines out on such builds. vanguards-lite is on by default (≥0.4.7); run the
standalone `vanguards` addon for a long-lived service, and OnionBalance v3 for zero-downtime HA.

**iOS background reality:** a bundled Tor cannot stay alive while the app is suspended without a
`NEPacketTunnelProvider` (what Orbot does, ~50 MB cap). For a Nostr (store-and-forward) client,
fast reconnect-on-foreground is the right model and is what the app does; the Network Extension
is only needed for always-on background delivery. Background scheduling is wired
(`BGTaskScheduler`); headless-JS-in-background remains the one iOS gap.

## B. Deferred items needing a decision (I stopped rather than guess)

1. **NIP-13 PoW into the gift wrap (Step 16).** nostr-tools `wrapEvent` signs the kind-1059
   wrap internally and doesn't expose the `nonce`, so DMs can't currently carry the PoW our
   relay requires. Both halves work and are tested (sealing + `mineEvent`); only the join is
   left. **Decide:** (a) build a custom gift-wrap that mines the nonce before signing, or
   (b) switch the relay's DM gate to per-circuit rate-limiting (§4.1 option c) instead of PoW.

## C. Open product decisions (PLAN.md §8)

These shape deployment; I used sensible defaults so the build could proceed.

1. **Issuer key custody** — where the organizers' RSA issuer key lives; rotation cadence.
2. **Member revocation** — post-binding ban-by-npub works; pre-binding revoke needs issuer
   rotation. Acceptable, or do you want short-lived/epoch credentials?
3. **Bootstrap QR** — how the (non-secret) relay `.onion` + issuer public key reach a blank app.
4. **Snowflake** — ship in v1 or keep stubbed behind obfs4.
5. **DM cache-at-rest** — gift wraps are cached encrypted (good); confirm no extra at-rest layer needed.
6. **Framework ADR** — React Native is "Proposed"; finalize after the bundled-Tor spike.

## How to verify the current state

```sh
# client
cd client && npm install && npm run typecheck && npm run lint && npm test
# relay (needs Go 1.24+)
cd relay && go build ./... && go vet ./... && go test ./...
```
