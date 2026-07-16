---
type: "query"
date: "2026-07-05T20:54:51.151350+00:00"
question: "When my users are downloading the apk for the first time, it is making the screen of the app non responsive and barely working, why is that? is it because the app is downloading a lot of text? idk, I want the experience of my users when they first load the apk to be smooth, the report the app interface being functional before tor connection and non functional after the tor connection."
contributor: "graphify"
outcome: "useful"
source_nodes: ["TorManager", "AppRuntime", "App.tsx", "subscriptionPlan.ts", "RelayClient", "sqliteStore.ts"]
---

# Q: When my users are downloading the apk for the first time, it is making the screen of the app non responsive and barely working, why is that? is it because the app is downloading a lot of text? idk, I want the experience of my users when they first load the apk to be smooth, the report the app interface being functional before tor connection and non functional after the tor connection.

## Answer

Expanded from original query via graph vocab: [tor, manager, runtime, startup, launch, connection, sync, bootstrap, performance, relay, main]. Static diagnosis: the UI is responsive before Tor because no relay backlog is being processed. When Tor becomes connected, App.tsx immediately calls startRelay. On a fresh empty cache, NEGENTROPY_SYNC reconciles the uncapped full feed and RelayClient.fetchById opens every 100-id chunk immediately; the DM plan also has no high-water mark or limit and, because the cold cache has too few authors for decoys, opens an unscoped kind-1059 subscription that can return every gift wrap on the relay. Each new event crosses the native bridge, is JSON parsed, Schnorr verified in pure JS, synchronously checked/written to SQLCipher, then contributes to throttled snapshots/renders; gift wraps additionally receive NIP-44 decrypt attempts in 32-item slices. With newArchEnabled=false this competes with touch/render on the JS thread. AppRuntime emits non-urgent snapshots every 250ms but App.tsx subscribes with setSnapshot directly and ignores the urgent flag. Therefore data volume contributes, but per-event crypto, synchronous storage, and repeated rendering are the main freeze. Recommended priority: two-phase bounded feed sync, delay DM subscription until a decoy pool exists and then scope it to me+decoys, queue cold backfill with low concurrency/batched writes, and honor non-urgent UI updates. APK size/extraction is separate and does not explain a freeze that starts exactly after Tor connects.

## Outcome

- Signal: useful

## Source Nodes

- TorManager
- AppRuntime
- App.tsx
- subscriptionPlan.ts
- RelayClient
- sqliteStore.ts