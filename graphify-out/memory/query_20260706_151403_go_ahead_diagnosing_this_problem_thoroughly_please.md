---
type: "query"
date: "2026-07-06T15:14:03.793607+00:00"
question: "go ahead diagnosing this problem thoroughly please"
contributor: "graphify"
outcome: "useful"
source_nodes: ["runCredentialExchange()", "startMailbox()", "stiq-up.sh", "TorManager", "organizer-server.mjs"]
---

# Q: go ahead diagnosing this problem thoroughly please

## Answer

Expanded from original query via graph vocab: [onboarding, credential, exchange, tor, onion, relay, organizer, identity, invite, blind, token, response]. Diagnosis: the strongest failure chain is server/client deployment skew, not the blind-RSA exchange itself. The installer version at HEAD referenced ORG_DIR before assignment under set -u (locally patched but not necessarily deployed), and successful reruns use systemctl enable --now without restarting already-running relay/organizer processes. Tor is restarted, so enabling or rotating relay onion authorization can leave the live organizer emitting a join code with a missing/stale oa key while the onion is locked to a new public key. Persisted invites also retain full old join codes across key/onion/organizer rotation. The client patch can only load the key it receives; missing or stale auth still yields the screenshot timeout. Further proven defects: no end-to-end mailbox readiness smoke test; exchange retries open new sockets but do not request NEWNYM, so circuits may be reused; organizer maxConcurrent shedding is not actually recovered by exact-event retry because Khatru v0.19.1 suppresses duplicate broadcasts; corrupt/transient invites.json reads silently become unknown-invite drops and are then deduped; client/native/UI flatten transport and response-validation causes into one timeout. Privacy findings: kind-9011 stores the membership token beside the npub, while token draws reveal that same credential to the organizer, making draw activity linkable to the bound npub; relay and organizer share one host and Unix user; full bearer join secrets are persisted and placed in deep links/clipboard; Android auth_private files are plaintext app files and never removed; SOCKS streams have no isolation; pending binding is globally scoped; mailbox logs include invite codes while relay mailbox diagnostics exclude kinds 9020/9023. Client and issuer unit tests pass, but no automated live client-relay-organizer test covers these boundaries.

## Outcome

- Signal: useful

## Source Nodes

- runCredentialExchange()
- startMailbox()
- stiq-up.sh
- TorManager
- organizer-server.mjs