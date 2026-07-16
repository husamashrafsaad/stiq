---
type: "query"
date: "2026-07-06T21:04:35.877076+00:00"
question: "it did not work, the onboarding is still stuck, make it functional so the user is registered and enters the community"
contributor: "graphify"
outcome: "corrected"
correction: "The live blocker was a wedged, memory-pressured production relay running a binary older than the bounded Badger cache fix; deploy the corrected relay and acknowledged-response organizer mailbox, then use a fresh invite."
source_nodes: ["runCredentialExchange()", "startMailbox()", "New()", "AppRuntime"]
---

# Q: it did not work, the onboarding is still stuck, make it functional so the user is registered and enters the community

## Answer

Expanded via graph vocabulary: [onboarding, credential, exchange, request, response, mailbox, relay, organizer, enrollment, session, community, runtime]. Live inspection corrected the earlier diagnosis: the production relay accepted TCP but returned no HTTP or WebSocket bytes, organizer sockets accumulated CLOSE-WAIT, and the relay had grown to about 600 MB under cgroup memory pressure. The deployed relay binary predated the repository bounded-Badger-memory fix. Deployed current relay, current acknowledged-response mailbox and organizer helpers, restarted services, and verified full 9020->9023 credential->9011 binding both on loopback and through the Tor onion; bound membership increased on each test. Client full 151-suite/1253-test gate passes and release APK is built. A fresh unused invite STIQ-Z6B8-LGMT-LVN2 is ready. Actual phone UI verification remains pending because no ADB device is attached.

## Outcome

- Signal: corrected
- Correction: The live blocker was a wedged, memory-pressured production relay running a binary older than the bounded Badger cache fix; deploy the corrected relay and acknowledged-response organizer mailbox, then use a fresh invite.

## Source Nodes

- runCredentialExchange()
- startMailbox()
- New()
- AppRuntime