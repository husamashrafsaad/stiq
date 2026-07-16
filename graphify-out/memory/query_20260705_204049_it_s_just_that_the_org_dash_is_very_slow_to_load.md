---
type: "query"
date: "2026-07-05T20:40:49.987027+00:00"
question: "it's just that the org dash is very slow to load, would it be better if I run it on another instant? or smth like that"
contributor: "graphify"
outcome: "useful"
source_nodes: ["Dashboard (issuer/)", "organizer-server.mjs", "server", "Tor"]
---

# Q: it's just that the org dash is very slow to load, would it be better if I run it on another instant? or smth like that

## Answer

Expanded from original query via graph vocab: [dashboard, organizer, tor, onion, load, performance, cache, server, instance, tunnel, ssh, http]. Live measurements show OrgDash local response around 1.2 ms, Node RSS about 49 MB, load average near zero, and about 1 GiB available RAM, so the server is not the bottleneck. The UI transfers about 341 KB raw per load because static files use Cache-Control no-store, eagerly loads 257 KB jsQR, and starts roughly 15 API fetches. A second instance would not remove Tor descriptor/circuit/rendezvous latency and would require copying organizer/issuer secrets plus remote relay connectivity. Recommend keeping it co-located, using an SSH local port forward for fast administration, and optimizing the onion path with gzip, cacheable versioned assets, lazy jsQR loading, and a consolidated bootstrap API.

## Outcome

- Signal: useful

## Source Nodes

- Dashboard (issuer/)
- organizer-server.mjs
- server
- Tor