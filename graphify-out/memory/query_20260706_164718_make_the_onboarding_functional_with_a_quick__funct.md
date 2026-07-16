---
type: "query"
date: "2026-07-06T16:47:18.778385+00:00"
question: "make the onboarding functional with a quick, functional fix and we can get to the rest later"
contributor: "graphify"
outcome: "useful"
source_nodes: ["runCredentialExchange()", "App.tsx", "stiq-up.sh", "organizer-server.mjs"]
---

# Q: make the onboarding functional with a quick, functional fix and we can get to the rest later

## Answer

Expanded from original query via vocab: [onboarding, credential, exchange, tor, relay, organizer, invite, join, auth, service, restart, mailbox]. Implemented matched quick fix: APK restarts Tor with join-code onion auth and requests NEWNYM between credential exchange retries; deployment explicitly restarts relay and organizer so STIQ_ONION_AUTH_KEY cannot remain stale; unused invite codes rebuild from current bootstrap config. Focused client tests, typecheck, issuer tests, graph update, and release APK build passed.

## Outcome

- Signal: useful

## Source Nodes

- runCredentialExchange()
- App.tsx
- stiq-up.sh
- organizer-server.mjs