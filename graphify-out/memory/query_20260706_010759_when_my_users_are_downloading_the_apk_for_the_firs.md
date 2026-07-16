---
type: "query"
date: "2026-07-06T01:07:59.997893+00:00"
question: "When my users are downloading the apk for the first time, it is making the screen of the app non responsive and barely working; the interface is functional before Tor connection and non functional after Tor connection. Make first load smooth without breaking anything."
contributor: "graphify"
outcome: "useful"
source_nodes: ["RelayClient", "subscriptionPlan.ts", "sqliteStore.ts", "App.tsx"]
---

# Q: When my users are downloading the apk for the first time, it is making the screen of the app non responsive and barely working; the interface is functional before Tor connection and non functional after Tor connection. Make first load smooth without breaking anything.

## Answer

Expanded from the original query via graph vocabulary: [tor, manager, relay, client, runtime, subscription, sync, startup, connection, performance, batch, sqlite]. Implemented bounded dynamic NIP-77 feed reconciliation, cooperative inbound frame batches, sequential 25-id fetch chunks, paged DM history that preserves the live root subscription and privacy fallback, a known-new SQLite save fast path, and delayed proactive token draws until sync completion. Added regression coverage for pagination, same-second cursors, fallback and manual resync, batching, fetch backpressure, and SQLite behavior. Verified 1244 Jest tests, TypeScript, changed-file ESLint, and debug/release Android APK builds.

## Outcome

- Signal: useful

## Source Nodes

- RelayClient
- subscriptionPlan.ts
- sqliteStore.ts
- App.tsx