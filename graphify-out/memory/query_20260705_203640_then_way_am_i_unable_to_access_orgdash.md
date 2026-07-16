---
type: "query"
date: "2026-07-05T20:36:40.084452+00:00"
question: "then way am I unable to access orgdash?"
contributor: "graphify"
outcome: "useful"
source_nodes: ["Dashboard (issuer/)", "organizer-server.mjs", "Tor", "Service"]
---

# Q: then way am I unable to access orgdash?

## Answer

Expanded from original query via graph vocab: [dashboard, organizer, onion, tor, hidden, service, http, listener, port, login, auth, session]. Live diagnosis found stiq-organizer active on 127.0.0.1:7799 and returning the organizer sign-in page. The dashboard onion kgpj73bo3pzoopjyrqms62rfwl3hama4cwcfjynonmmcjxfnxzaslkad.onion is configured to forward onion port 80 to 7799 and has an authorized_clients key. The saved dashboard access card matches the onion, and its private key matches Tor's authorized public key. A Tor request without that private client-auth key fails at SOCKS before HTTP. Therefore the user's Tor Browser lacks the current key, has a stale key, or is using the relay onion instead of the dashboard onion.

## Outcome

- Signal: useful

## Source Nodes

- Dashboard (issuer/)
- organizer-server.mjs
- Tor
- Service