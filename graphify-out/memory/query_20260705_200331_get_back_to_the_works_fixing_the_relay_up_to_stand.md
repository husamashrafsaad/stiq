---
type: "query"
date: "2026-07-05T20:03:31.289234+00:00"
question: "get back to the works fixing the relay up to standard"
contributor: "graphify"
outcome: "useful"
source_nodes: ["New()", "Membership", "MemStore", "badgerSpentSet", "Limiter"]
---

# Q: get back to the works fixing the relay up to standard

## Answer

Expanded from original query via graph vocab: [badger, memory, token, spent, retry, event, storage, store, relay, publish, timeout, membership]. Implemented bounded Badger profiles for the event and spent-token databases, exact-event idempotent token spending with legacy fail-closed compatibility, and a race-free in-memory store wrapper. Full Go tests and race checks pass. Deployed static binary e24faee48e9599fdcdcadf7bcfc910c395e57d3ea0a4189b2d5d9075e1d12a39 atomically with rollback backup. Live relay and Tor onion health pass; heap dropped to 30 MiB with zero cgroup high/max/OOM events.

## Outcome

- Signal: useful

## Source Nodes

- New()
- Membership
- MemStore
- badgerSpentSet
- Limiter