---
type: "query"
date: "2026-07-05T14:34:00.392029+00:00"
question: "posts are still failing, what would be the best strategy to diagnose what's happening?"
contributor: "graphify"
outcome: "useful"
source_nodes: ["AppRuntime", "RelayClient", "StiqSocketModule", "Limiter", "New()"]
---

# Q: posts are still failing, what would be the best strategy to diagnose what's happening?

## Answer

Expanded from original query via graph vocab: [posting, publish, event, relay, response, socket, token, draw, timeout, reject, failed, reconnect]. The current live failure mechanism is relay unresponsiveness: stiq-relay is active but its health endpoint times out; cgroup memory is about 555 MB, anonymous heap about 553 MB, and memory.high events rose from 118417 to 121569 in minutes. This causes publish() to resolve as timeout because RelayClient waits for an OK frame. Best next step: add loopback-only Go pprof/runtime metrics and privacy-safe per-event correlation logs, restart once, capture heap profiles at increasing memory levels, and reproduce a tiny text post while capturing matching client socket/send/OK-or-close telemetry. Do not guess from optimistic UI alone; distinguish OK:false rejection, socket close/no OK, and client-side lost acknowledgement. The earlier connection cleanup reduced the leak but did not eliminate it.

## Outcome

- Signal: useful

## Source Nodes

- AppRuntime
- RelayClient
- StiqSocketModule
- Limiter
- New()