# myhandofftor3 — session handoff + Tor/publish diagnostic brief

**Branch:** `claude/multi-bug-investigation-cbabbb` (13 commits ahead of `master` merge-base `4ba8dcf`; **NOT merged**)
**Date:** 2026-07-10
**Purpose:** (1) record everything built this session and the architecture behind it, (2) map exactly how the client talks to the *outside* — the relay and other users, (3) hand the next session a **focused, grounded starting point** for the diagnostic we're about to run: *"Tor is less stable than it was, and posts are not being posted anywhere."*

This document is written to be read cold. File:line references are to this worktree.

---

## 0. TL;DR — read this first if you're here to fix the two live symptoms

We changed a lot of Tor lifecycle and publish-path code this session. Two changes are the **prime suspects** and each has a **one-line or small revert**. Start here before instrumenting anything.

### 🔴 Smoking gun #1 — "posts not posting anywhere": per-blind-post isolated Tor circuit
[`client/src/nostr/torSocket.ts:55`](client/src/nostr/torSocket.ts:55) — `ISOLATE_BLIND_PUBLISH_CIRCUIT = true`.

Every **feed post** (once a community key is loaded, which is always in a real community) is a *blind post*. With this flag ON, a blind post is **not** published on the warm, already-connected feed socket. Instead `openPublishCircuit()` opens a **brand-new onion rendezvous** — its own Tor circuit — for that single publish ([`torSocket.ts:213-237`](client/src/nostr/torSocket.ts:213), [`RelayClient.ts:487-539`](client/src/nostr/RelayClient.ts:487) `publishIsolated`). This was added deliberately for anonymity (so the blind write and your identity-scoped REQs don't share a circuit the relay can correlate).

**Why it explains the symptom exactly:** the feed can be Connected and streaming (shared socket healthy) while *every post* silently fails, because each post needs its **own** fresh rendezvous to complete within a 60s timeout ([`RelayClient.ts:516-522`](client/src/nostr/RelayClient.ts:516)). On an unstable Tor network that second circuit repeatedly times out or `openPublishCircuit()` returns `null` → the publish resolves `{accepted:false, offline:true}` → the outbox entry stays `'sending'` forever ([`AppRuntime.ts:1941-1948`](client/src/app/AppRuntime.ts:1941)) with **nothing ever reaching the relay**. "App shows Connected, feed loads, posts go nowhere" is the precise fingerprint of this flag.

The code's own comment ([`torSocket.ts:48-54`](client/src/nostr/torSocket.ts:48)) flags it: *"slower and more failure-prone… under on-device Tor validation — if it proves unreliable on a real device, revert this const to `false` (byte-identical to the previous single-circuit publish)."*

> **Diagnostic lever:** flip `ISOLATE_BLIND_PUBLISH_CIRCUIT` to `false`, rebuild, and re-test posting. If posts start landing, this is confirmed root cause. (Anonymity trade-off is real — see §6 — but for the diagnostic it's the cleanest A/B.)

### 🔴 Smoking gun #2 — "Tor less stable": stale `'connected'` during the now-blocking disconnect, then no auto-retry
Wave-1 made native `stopTor()` **block** its JS promise on confirmed daemon death for up to ~10s ([`StiqTorModule.kt:495-552`](client/android/app/src/main/java/com/stiq/client/StiqTorModule.kt:495)). `TorManager.disconnect()` sets state to `'disconnected'` **only after** that promise resolves ([`TorManager.ts:271-278`](client/src/tor/TorManager.ts:271)) — so for up to ~10s `getState()` still reports `'connected'` even though `this.socks` was already nulled synchronously.

Failure chain:
1. App backgrounds → after a 30s grace timer, `void manager.disconnect()` fires **fire-and-forget** ([`App.tsx:944-969`](client/App.tsx:944)).
2. User reopens **inside the ~10s stop window** (a very normal "away 30-40s and back" cadence). The `AppState==='active'` handler checks `if (manager.getState() !== 'connected')` ([`App.tsx:906-943`](client/App.tsx:906)) — but state is **stale `'connected'`**, so it takes the false branch: it only calls `refreshFeed()`, **never `runCascade()`**.
3. The native stop finally resolves → `setState('disconnected')`. But the `onChange` dispatcher schedules the **only** automatic retry gated to `state === 'offline'` — **`'disconnected'` gets no retry** ([`App.tsx:1637-1664`](client/App.tsx:1637), retry at :1659).
4. App is now fully torn down: no relay socket, no cascade running, no retry scheduled. Network-change and relay-escalation paths all gate on `getState()==='connected'` (now false) so they no-op too. **Every post queues forever** because `startRelay()` refuses to run while not connected.

Recovery requires a *second* full background→foreground cycle (which this time sees `'disconnected'` and does call `runCascade()`) or a manual Retry. This is intermittent and timing-dependent — exactly "less stable than it was." **Not covered by any test** (`TorManager.test.ts`'s fake backend resolves `stop()` instantly, so the slow-stop race is unexercised).

> **Diagnostic levers (pick per confirmation):** (a) make the `AppState 'active'` handler treat a null socks / in-flight stop as not-connected, or check `manager.getSocksProxy()` instead of `getState()`; (b) schedule the auto-retry for **both** `'offline'` and `'disconnected'` when `desiredConnected` is true; (c) don't fire-and-forget the background disconnect, or cancel it on foreground before it lands.

Everything below is the full grounding for these two and the rest of the surface.

---

## 1. What I did this session (13 commits, `9f3f1e9`→`b17434d`)

The session started as a 13-bug megafix (multi-agent: Sonnet implementers, Opus reviewers, me diagnosing/critiquing) and grew a `/goal` round (embed feature, DM replies, DM gradient, posting). Commits, newest→oldest:

| Commit | What |
|---|---|
| `b17434d` | harden(channel-embed): apply adversarial-review findings (payload cap, name clamp/sanitize, owner npub on card, no silent auto-follow, unknown-channel resolve, tappable cards) |
| `351f382` | feat(channels): navigate-only channel/space card embeds + request-to-join UI |
| `f4134d3` | feat(embed): self-contained `stiq:space` token codec + saved-embed channel variant |
| `8db7333` | feat(invite): retire key-carrying invite fragment — navigate-only links |
| `d21c222` | **fix(sync): live feed tail is limit-only — never time-gate the live stream** |
| `5adebd0` | **fix(posting/dm): confirm-on-OK**, DM peer gradient, swipe hardening |
| `bcd90d6` | fix(dm): swipe-to-reply feel — full-row hit area, easier commit, swipe-over-bubble |
| `6227baa` | fix(dm): View-profile overlay z-order + canonical gradient seed |
| `a7b7834` | fix(wave4-5): ChannelPostView comment attribution + Opus review findings |
| `4ffcea3` | fix(wave3b): MainScreen integration — memo invalidation, comment attribution, DM header, embed nav, pagination |
| `a32c292` | fix(wave3a): DM conversation chain + channels chain |
| `54ed3f6` | **fix(wave2): standing live feed REQ + newest-first cold sync + scroll-back API**; snapshot storeVersions, resolved-feed profiles, gradient auto-claim |
| `9f3f1e9` | **fix(wave1): PIN unlock stability, Tor crash-proofing + `:tor` process isolation, ingest-time attribution warmup** |

**Bold rows are the ones that touch the outside (Tor transport + relay wire).** The rest are UI/feature/attribution/gradient work that doesn't move packets. For the diagnostic, `9f3f1e9` (Tor lifecycle), `54ed3f6`/`d21c222` (subscriptions), and `5adebd0` (confirm-on-OK) are the relevant surface.

### The 13 original bugs — all fixed
PIN unlock instability, onboarding freeze, oldest-first history download, ~3-min propagation latency, OS-kill crash (SIGABRT), no channel optimistic render, anonymous comments, missing profile posts, gradient inconsistency, no DM profile nav, DM name/npub order, broken channel links (→ replaced with embeds), DM swipe-reply. Gate stayed green throughout (final ~198 suites / ~1803 jest tests).

### One thing we explicitly reverted (do not reintroduce)
An early attempt fixed the propagation-latency/stuck-post bug with a **timestamp `since`-margin patch** (`BLIND_FEED_FUZZ_SECONDS=180`) — widening the live REQ `since` to catch back-dated blind posts. **The user rejected this as a "stupid patch."** We reverted it and replaced it with the proper engineering fix: a **limit-only live tail** (no `since` at all — see §3.2) plus **confirm-on-OK** (don't wait for an echo — see §3.3). **Do not re-add any `since`/timestamp-margin coupling.** The blind-post back-dating itself (`fuzzBlindCreatedAt`, `BLIND_TS_BUCKET_SECONDS=180`, [`blindPost.ts`](client/src/blind/blindPost.ts)) is a **privacy feature and must stay.**

---

## 2. Architecture I built / touched — the four subsystems

### 2.1 Tor transport lifecycle (wave-1, `9f3f1e9`) — the biggest change to the outside

**Native (Android):**
- **`:tor` process isolation** ([`AndroidManifest.xml:81-85`](client/android/app/src/main/AndroidManifest.xml:81)). `TorService` (which runs `tor_run_main()` in-process) now lives in a separate `:tor` OS process. `tor_run_main()` can't be called twice in one process (`pubsub_install` asserts → SIGABRT) — isolating it means a re-entry abort kills only `:tor`, not the whole app. **This fixed the OS-kill crash bug.** Note: the IPtProxy pluggable-transport Controller/SOCKS (obfs4/snowflake/webtunnel) stays in the **main** process; only the tor daemon is isolated. The two processes talk over `127.0.0.1` (PT listener) + a filesystem Unix-domain **ControlSocket** under app-private storage.
- **Single-thread `lifecycleExecutor`** ([`StiqTorModule.kt:93-94`](client/android/app/src/main/java/com/stiq/client/StiqTorModule.kt:93)) serializes ALL slow native work so a start and a stop (or two starts) can never interleave over the shared TorService/Controller/torrc.
- **`startTor()` teardown barrier** ([`StiqTorModule.kt:376-394`](client/android/app/src/main/java/com/stiq/client/StiqTorModule.kt:376)): polls `isTorControlAlive` every 200ms for up to **12,000ms**; if the prior daemon is still alive it **fails clean** (`failStart`, no "proceed anyway") rather than risk the re-entry SIGABRT. ⚠️ **No forced-kill fallback** — a genuinely wedged `:tor` relies on the OS reclaiming it (unbounded).
- **`stopTor()` blocking confirmation** ([`StiqTorModule.kt:495-552`](client/android/app/src/main/java/com/stiq/client/StiqTorModule.kt:495)): does the actual unbind/stopService **immediately** (synchronously), then enqueues a bounded wait (up to **10,000ms**) polling `isTorControlAlive` before resolving the JS promise. This is the wave-1 behavior change — stop now **blocks on confirmed death** instead of resolving instantly. (Escape hatch: after 10s it resolves anyway with a warning.)
- **Per-generation `ServiceConnection`** + `handleTorProcessDeath` ([`StiqTorModule.kt:115-124,560-570`](client/android/app/src/main/java/com/stiq/client/StiqTorModule.kt:115)): an *unexpected* `:tor` death (abort/OOM) fires `onServiceDisconnected` → fails a pending start or emits `error` → lets the reconnect cascade recover. `lifecycleGeneration` / `controlMonitorGeneration` (AtomicLongs) invalidate stale attempts/monitors.

**JS state machine ([`TorManager.ts`](client/src/tor/TorManager.ts)):**
- `connect()` no-ops if already `'connected'`; else `supersede()` and — **only if a prior attempt was in-flight** — `await backend.stop()` first ([`TorManager.ts:160-169`](client/src/tor/TorManager.ts:160)).
- `disconnect()` nulls `socks` synchronously but sets `'disconnected'` **only after** the (now slow) `backend.stop()` ([`TorManager.ts:271-278`](client/src/tor/TorManager.ts:271)) — **the state-lag in smoking gun #2.**
- Bootstrap timeout is "no forward progress"-based ([`TorManager.ts:207-218`](client/src/tor/TorManager.ts:207)); the native 12s teardown wait emits no percent, so it counts against this clock (suspect (d) below).

**Foreground/background arbitration:**
- One native daemon is shared between the foreground (`App.tsx`) and the background WorkManager sync (`syncTask.ts`), arbitrated by cooperative flags in [`foregroundLock.ts`](client/src/tor/foregroundLock.ts) (bidirectional: `foregroundOwnsTorNow()`, `backgroundSyncOwnsTorNow()`, `requestBackgroundSyncAbort()`, `waitForBackgroundSyncRelease()`). **There is no OS-level mutex** — the native `lifecycleExecutor` serializes actual calls, but two JS `TorManager` instances can each be "mid-`connect()`" at the JS level.
- **The whole foreground cascade** lives in one `useEffect` in [`App.tsx:343`](client/App.tsx:343): ladder helpers (`directConnect`, `coldConnect` walking webtunnel→obfs4→snowflake, `connectBest` 'auto' policy), `runCascade()` single-flight guard, `scheduleRetry(1500)` (the **only** auto-retry, invoked from **only** the `state==='offline'` branch of `onChange`).

### 2.2 Subscriptions / live-tail (wave-2 `54ed3f6`, `d21c222`)
- **Standing live feed REQ is now limit-only** — `buildLiveFeedFilter(feedLimit) => {kinds: FEED_KINDS, limit: feedLimit}` with **no `since`** ([`subscriptionPlan.ts:289-291`](client/src/nostr/subscriptionPlan.ts:289), wired at :427). **Why:** khatru applies a REQ filter's `since` to **every live-broadcast event**, not just the initial backlog — so a `since`-bounded standing sub silently drops back-dated blind posts / resends / clock-skewed events. This is the engineering fix that replaced the rejected timestamp patch, and it's **load-bearing for propagation latency dropping from ~3min to instant.**
- `buildFeedFilter` (with `since`/`limit`) is kept **only** for the NIP-77 negentropy backlog reconciliation, never for the live tail.
- **Newest-first cold sync** (50 most-recent on cold start) + **scroll-back pagination** (`PagedBackfillState`/`requestOlder`) fixed the oldest-first history download bug.

### 2.3 Publish confirmation (`5adebd0`) — confirm-on-OK
[`AppRuntime.ts:1925-1976`](client/src/app/AppRuntime.ts:1925) `deliver()`: on `result.accepted` it now calls `confirmDelivery` **immediately** for ALL kinds. Previously an `ECHOES_BACK` set waited for the event to loop back through the live feed REQ — but a blind post's back-dated `created_at` could fall below the old `since` and the echo never arrived, so the post appeared stuck-but-was-actually-delivered. `markEchoed` ([`AppRuntime.ts:1990-1994`](client/src/app/AppRuntime.ts:1990)) is now a harmless redundant no-op for an already-removed outbox id. **This fixed the "stuck progress bar but ON the relay" bug** — which is *different from* today's "never reaches the relay" symptom (see §5).

### 2.4 Embed system + request-to-join (`8db7333`→`b17434d`)
Replaced the broken "share a link" with **navigate-only embeds**. Self-contained `stiq:space:<base64url(JSON)>` token ([`spaceEmbed.ts`](client/src/channels/spaceEmbed.ts)) carries `{kind, owner, identifier, name?, private, gradient?}` so a private-group card renders **offline** (a non-member can't fetch relay-scoped 39000 metadata). **Navigate-only: never carries a key/invite-code.** Hardened after adversarial review (payload cap 1024, name clamp 80 + control/bidi/zero-width sanitize, owner npub on card to fight spoofing, no silent auto-follow). Wired into every link detector (composer, feed `RichText`, DM, comments — the bug-#12 lesson: a custom token renders as dead text unless *every* renderer recognizes it). Request-to-join reuses the pre-existing request→approve→key-delivery machinery (kind-9021 join req → `addGroupMember` → kind-30079 `deliverCurrentSpaceKeyTo`). **This subsystem does not touch the Tor/publish path** — it's navigate + relay-fetch only; not a diagnostic suspect.

---

## 3. How it interacts with the *outside* — relay + other users

This is the wire model the diagnostic needs. Everything rides **Tor SOCKS** — no clearnet path ever.

### 3.1 The socket
- Native `StiqSocket` = OkHttp WebSocket over Tor SOCKS ([`torSocket.ts:81-195`](client/src/nostr/torSocket.ts:81)). **Every socket gets a unique `socketId` used as the SOCKS username/password** ([`torSocket.ts:154`](client/src/nostr/torSocket.ts:154)) → engages Tor's `IsolateSOCKSAuth` → **each logical session rides its own circuit** (feed/subs, enrollment, token-draw, and — with the flag on — *each blind publish*).
- The relay endpoint is **the active community's `relayUrl`** (from the join code, resolved via `runtime.activeRelayUrl`), **not** the static `RELAY_ONION_WS` fallback (empty by default, [`config.ts:87`](client/src/config.ts:87)). `startRelay()` ([`App.tsx:1426-1629`](client/App.tsx:1426)) builds the shared long-lived socket with `createTorRelaySocket(manager, activeRelayUrl)` and **guards on `manager.getState()==='connected'`** — if Tor isn't up, `relay` stays `null` and `deps.publish` resolves `{accepted:false, offline:true}`.

### 3.2 Publish path (compose → relay)
`ComposerScreen.doPublish` → `App.tsx onSubmit` (try/catch + Alert on throw, [`App.tsx:1961-1983`](client/App.tsx:1961)) → `AppRuntime.post()` ([`AppRuntime.ts:5542`](client/src/app/AppRuntime.ts:5542)): builds + signs with `feedSigner`, then `publishOptimistic` (store.save + outbox 'sending' + `void deliver`). `deliver` → `deps.publish(event)` ([`App.tsx:1036-1039`](client/App.tsx:1036)) → `RelayClient.publish` ([`RelayClient.ts:453-458`](client/src/nostr/RelayClient.ts:453)) which routes:
- **normal writes + all subscriptions** → the ONE shared long-lived socket (`publishShared`);
- **blind posts** (tags carry `stiq_token`) → `publishIsolated` over a **fresh sibling socket / new circuit** when `openPublishCircuit` is present ([`RelayClient.ts:487-539`](client/src/nostr/RelayClient.ts:487)) — **this is smoking gun #1.**

### 3.3 Blind tokens / draw
`feedSigner` ([`AppRuntime.ts:1380-1407`](client/src/app/AppRuntime.ts:1380)) signs blind posts; on `BlindTokensExhausted` it calls `drawTokensNow()` and retries the sign **once**, else re-throws **before** `publishOptimistic` runs → **no outbox entry, only the Alert**. `drawTokens` ([`App.tsx:1340-1372`](client/App.tsx:1340)) needs an active community key + `waitForTor(60_000)`, then `runTokenDraw` (kind-9024 req / kind-9025 resp) over its own fresh Tor circuit(s). Proactive top-up `maybeDrawTokens` runs on `relay.onSynced`, retries 5×30s then gives up until next connect.

### 3.4 Relay admission + broadcast to other users
Relay is Go/**khatru** (vendored `fiatjaf/khatru`). A blind feed post (carries `stiq_token`) routes to `handleBlindPost` ([`membership.go:382-440`](relay/internal/policy/membership.go:382)) **regardless of kind allow-listing**: kind must be permitted, tokens deduped by TokenID, RSA-verified against `postingKeys()`, weight-priced `need` met, then `SpendAllForEvent`. Any failure → `OK <id> false <msg>` = **a definitive relay NO** (distinct from never reaching a relay). On accept, khatru's `StoreEvent` hooks run (`db.SaveEvent`) and khatru's **internal listener matches the stored event against every live subscription's filter** — including the poster's own `feed` REQ **and every other connected user's `feed` REQ** — and pushes EVENT frames. **That broadcast/fan-out to other users is khatru-internal, not stiq code.** This is why the limit-only live tail (§2.2) matters: a `since`-bounded REQ would make khatru drop the very broadcast that delivers your post to everyone else.

**Rejection classification quirk (audit, low urgency):** `membership.go:88 reason(code,msg)` emits `"[code] msg"`, but client `classifyRejection` ([`RelayClient.ts:201-214`](client/src/nostr/RelayClient.ts:201)) expects a bare `code:` prefix at string start → every relay reject parses to `code=''` → default non-retryable. Benign for policy blocks, but **wrong for `codeRecordTokenError`/`codeRecordMembershipError`** (transient relay-side storage hiccups that should retry but get marked permanent). Worth fixing but not a "posts nowhere" cause.

---

## 4. Full connect/disconnect call-site map (for the diagnostic)

- **Foreground** ([`App.tsx`](client/App.tsx)): construct at :369; 6 `manager.connect()` sites (531/590/673/723/755/774); ~14 `manager.disconnect()` sites (626,664,690,739,805,828,871,967,1133,1172,1205,1247,1491,1777). The background-grace one at **:967 is fire-and-forget** (`void`) — the rest `await`.
- **Background** ([`syncTask.ts`](client/src/background/syncTask.ts)): its **own** `TorManager` (created :121, `transport:'webtunnel'`, 5-min bootstrap timeout) driving the **same** native daemon. `connect()` at :137/:166, `disconnect()` at :146/:212 (only if `connected`). Hard 85s wall under a 90s HeadlessJsTask. Re-checks `foregroundOwnsTorNow()` before every native connect.
- **`onChange` dispatcher** ([`App.tsx:1637-1664`](client/App.tsx:1637)): mirrors state → opens relay on `'connected'` → closes relay + clears bar on `'offline'`/`'disconnected'` → **schedules auto-retry ONLY on `'offline'`.**

---

## 5. "Never reaches the relay" — the three distinct root-cause shapes

The **old** stuck-post bug (progress bar forever, but the post WAS on the relay) is fixed by confirm-on-OK (§2.3). **Today's** report ("posts not posted *anywhere*") is a different animal with three observably-different causes — the diagnostic should determine *which*:

**(a) Transport never up** — `relay` stays `null` → `deps.publish` always `{offline:true}` → outbox stuck `'sending'`, waiting on `onRelayConnected`'s flush loop ([`AppRuntime.ts:1832-1835`](client/src/app/AppRuntime.ts:1832)) that never fires. *This is what smoking gun #2 produces.* Quiet progress bar, no red badge.

**(b) Token draw fails** — `post()` throws **before** any outbox entry exists → one-shot Alert, no trace, no auto-retry. If the user misses/dismisses the Alert the post "went nowhere" with zero record.

**(c) Relay rejects (`OK false`)** — genuine terminal state, user-visible reason + Retry/Cancel. This one is *working as intended*.

**(d) Blind per-post circuit fails** (orthogonal to a-c) — feed socket healthy, but the post's **own** rendezvous times out/`null` → `{offline:true}` → stuck `'sending'` forever even though the app shows Connected. *This is smoking gun #1.* **This best matches the reported symptom** ("posting on this build, posts not made, but app otherwise works").

**Fast triage to tell them apart on-device:** watch the outbox status. Stuck `'sending'` = (a) or (d) [transport vs per-post circuit]; **no outbox entry at all + an Alert** = (b) [token draw]; **red "rejected" + reason** = (c) [relay said no]. Then: if feed is live/streaming while posts stick → (d), flip `ISOLATE_BLIND_PUBLISH_CIRCUIT=false` to confirm. If feed is *also* dead/stale → (a), chase smoking gun #2.

---

## 6. Prioritized suspect list for the Tor diagnostic

Ranked by likelihood × how directly it explains *both* symptoms. All grounded in the read-only recon (2 Sonnet mappers over the Tor lifecycle + publish circuit).

| # | Suspect | File:line | Explains | Quick lever |
|---|---|---|---|---|
| **1** | **Per-blind-post isolated circuit** — every post needs its own fresh rendezvous | [`torSocket.ts:55`](client/src/nostr/torSocket.ts:55), `213-237`; [`RelayClient.ts:487-539`](client/src/nostr/RelayClient.ts:487) | posts-nowhere (feed still fine) | flip `ISOLATE_BLIND_PUBLISH_CIRCUIT=false` |
| **2** | **Stale `'connected'` during blocking disconnect → no retry on `'disconnected'`** | [`TorManager.ts:271-278`](client/src/tor/TorManager.ts:271); [`App.tsx:906-943`](client/App.tsx:906),`1637-1664` | both (intermittent offline + posts queue) | retry on `'disconnected'` too; check `getSocksProxy()` not `getState()` in AppState-active |
| **3** | **Wedged `:tor` → fail-clean start with no forced-kill** — every reconnect re-pays 12s wait, never frees the daemon | [`StiqTorModule.kt:376-394`](client/android/app/src/main/java/com/stiq/client/StiqTorModule.kt:376) | persistent instability | add a forced-stop/kill fallback after N clean-fails |
| **4** | **Latency stacking on single-thread `lifecycleExecutor`** — rapid mode/community switch can stack ~30s (12s + 10s + 12s) | [`StiqTorModule.kt:93-94`](client/android/app/src/main/java/com/stiq/client/StiqTorModule.kt:93) | "unresponsive on switch" | debounce/coalesce switch-driven reconnects |
| **5** | **Teardown wait eats the bootstrap budget** — 12s no-percent wait counted against the 20s `DIRECT_REPROBE_TIMEOUT_MS` | [`TorManager.ts:207-218`](client/src/tor/TorManager.ts:207); [`App.tsx:410-411,656-657`](client/App.tsx:410) | slow reconnect, spurious fallback to bridges | start the bootstrap clock after teardown, or emit a "tearing down" phase |
| **6** | **Token-draw over flaky Tor → no outbox entry** | [`AppRuntime.ts:5542-5551`](client/src/app/AppRuntime.ts:5542); [`App.tsx:1340-1372`](client/App.tsx:1340) | posts-nowhere-no-trace | queue on draw-fail instead of throw; surface persistent banner |
| 7 | Rejection format mismatch marks transient relay-storage errors permanent | [`membership.go:88`](relay/internal/policy/membership.go:88); [`RelayClient.ts:201-214`](client/src/nostr/RelayClient.ts:201) | rare dead posts | align reject-reason parsing with `[code]` format |

### Suggested instrumentation for the on-device diagnostic
1. **Log the publish path outcome** in `deliver()` — accepted / `{offline}` / rejected + which socket (shared vs isolated) + elapsed. This alone disambiguates suspects 1/2/6 vs 3.
2. **Log every `TorManager` state transition with a timestamp** and whether `socks` is null — to *see* the stale-`connected` window (suspect 2) live.
3. **Log native `startTor`/`stopTor` entry+exit + teardown-barrier duration** (`StiqTorModule.kt`) — to catch wedged-daemon 12s waits (suspect 3) and stacking (suspect 4).
4. **A/B the flag:** one build `ISOLATE_BLIND_PUBLISH_CIRCUIT=true`, one `false`. If posting reliability flips, suspect 1 is confirmed and we design the periodic-retry follow-up (the comment's promised mitigation) rather than eating the anonymity cost permanently.

---

## 7. Constraints / gotchas the next session must respect

- **node_modules is a JUNCTION in this worktree — NEVER `npm install`.** `@noble/hashes` must stay **v1.8.0 at top-level** (blind-RSA shim) with v2 nested; a bare install/dedupe hoists v2 and silently kills onboarding. Use `npm ci` and always run `npm run verify-deps` (the hard gate). See `client/CLAUDE.md`.
- **Do NOT weaken blind-post back-dating** (`fuzzBlindCreatedAt`, `BLIND_TS_BUCKET_SECONDS=180`) — privacy. **Do NOT reintroduce any `since`/timestamp-margin patch** on the live feed REQ (the rejected "stupid patch"). The correct fix is the limit-only tail.
- **Never `new URL()` at runtime** (Hermes-broken) — use the pure-string parser in `url.ts`.
- **Branch is NOT merged to master.** `:tor` isolation still needs an on-device background↔foreground crash-repro before ship.
- **Build:** `cd client && npm run verify-deps` then `cd client/android && ./gradlew assembleDebug`; install `app-arm64-v8a-debug.apk`. `JAVA_HOME` → JDK 17.
- **Relay SSH:** `root@43.98.175.213` with `id_stiq` key (relay is systemd; khatru is vendored, not in `relay/` tree — the broadcast/fan-out logic lives inside khatru).

---

## 8. One-paragraph brief for the diagnostic session

*"On branch `claude/multi-bug-investigation-cbabbb`, wave-1 (`9f3f1e9`) rebuilt the Tor lifecycle (`:tor` process isolation, single-thread executor, a 12s start-teardown barrier that fails-clean, and a stop that now blocks up to 10s on confirmed daemon death) and `5adebd0`/`d21c222` reworked the publish path (confirm-on-OK, limit-only live tail, and per-blind-post Tor-circuit isolation). Two of these are the prime suspects for 'Tor less stable + posts nowhere.' First: `ISOLATE_BLIND_PUBLISH_CIRCUIT=true` ([`torSocket.ts:55`](client/src/nostr/torSocket.ts:55)) makes every post open its OWN fresh onion rendezvous separate from the healthy feed socket — under flaky Tor the feed streams while every post silently times out into a permanently-'sending' outbox entry; flipping the flag to `false` is the clean A/B. Second: `disconnect()` sets state to 'disconnected' only after the now-slow native stop ([`TorManager.ts:271-278`](client/src/tor/TorManager.ts:271)), so a background→foreground bounce inside that window leaves `getState()` stale-'connected'; the AppState-active handler skips reconnect, and the auto-retry is gated to 'offline' only ([`App.tsx:1637-1664`](client/App.tsx:1637)) — 'disconnected' never retries, stranding the app offline with posts queued forever. Start by instrumenting the publish outcome + Tor state transitions on-device and A/B-ing the isolation flag."*
