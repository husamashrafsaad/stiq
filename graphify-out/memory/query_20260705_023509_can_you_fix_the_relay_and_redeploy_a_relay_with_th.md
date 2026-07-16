---
type: "query"
date: "2026-07-05T02:35:09.406622+00:00"
question: "can you fix the relay and redeploy a relay with the fix?"
contributor: "graphify"
outcome: "useful"
source_nodes: ["Limiter", ".admitMailbox()", "TestMailboxIdleConnectionsSwept", "New()", "ratelimit.go"]
---

# Q: can you fix the relay and redeploy a relay with the fix?

## Answer

Expanded from original query via graph vocab: [relay, rate, limit, limiter, mailbox, connection, websocket, memory, sweep, context]. Root cause: relay/internal/ratelimit.Limiter keyed mailboxConn by *khatru.WebSocket and retained closed Khatru connection objects until a five-minute sweep, pinning their underlying request/context/negentropy state under connection churn and causing OOM on the 1.6 GiB host. Fix: add Limiter.ForgetConnection(ctx), wire it to relay.OnDisconnect in relayapp.New, retain idle sweep only as fallback, and add correctness plus 10,000-connection churn regressions. All relay tests passed; exact binary accepted a current-format blind post; deployed SHA-256 9201a07eb65af906c6bb463a11276103939f29dfb5c320279fd6bb4824541c7d. Restored mailbox caps 240/min, 12/connection/min, organizer maxConcurrent 4; added systemd MemoryHigh 512M and MemoryMax 768M. Live RSS remained ~30 MiB past five minutes with zero restarts/OOM.

## Outcome

- Signal: useful

## Source Nodes

- Limiter
- .admitMailbox()
- TestMailboxIdleConnectionsSwept
- New()
- ratelimit.go