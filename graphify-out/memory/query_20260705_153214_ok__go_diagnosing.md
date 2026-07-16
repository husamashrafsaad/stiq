---
type: "query"
date: "2026-07-05T15:32:14.830433+00:00"
question: "ok, go diagnosing"
contributor: "graphify"
outcome: "useful"
source_nodes: ["New()", "Limiter", "RelayClient", "openBadgerSpentSet()", "Diagnostics"]
---

# Q: ok, go diagnosing

## Answer

Expanded from graph vocabulary: [memory, relay, connection, limiter, disconnect, health, runtime, profile, websocket, mailbox, publish, timeout]. Deployed loopback-only pprof/runtime diagnostics and privacy-safe event decision logging. Forced-GC heap profile showed 173.15 MB live heap; 166.41 MB (96.1%) was github.com/dgraph-io/badger/v4/skl.newArena. The relay opens two Badger databases: the event store and spent-token store. Both use Badger defaults: 64 MiB memtables, up to 5 memtables, and 256 MiB block cache per DB. Runtime diagnostics showed one active connection, zero limiter users/mailbox connections, and 43 normal goroutines, disproving the limiter as the current dominant allocation. Under writes, arena pages become resident until the 512 MiB MemoryHigh threshold throttles the relay, causing health and publish OK responses to time out. Secondary risk: posting tokens are persisted as spent during admission before event storage/ack, so a timed-out attempt may make retrying the identical outbox event fail as already spent. Diagnostic relay is live and healthy; no fresh user post reached event tracing before report.

## Outcome

- Signal: useful

## Source Nodes

- New()
- Limiter
- RelayClient
- openBadgerSpentSet()
- Diagnostics