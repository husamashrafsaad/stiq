---
type: "investigation"
date: "2026-07-06T01:40:31.252858+00:00"
question: "It seems like some users, when they are in the onboarding process, their tour is not connecting. It is taking a very long time and it's failing, while other users it works. I suspect that the problem might be in the tour connection cascade in the onboarding process, where it's launching an early step without reaching 100% tour connection. Maybe it's somewhere else and not there. Investigate this, and investigate it thoroughly, and try to fix it."
contributor: "graphify"
outcome: "useful"
source_nodes: ["TorManager", "App.tsx", "OnboardingScreen.tsx", "runCredentialExchange", "torSocket.ts", "StiqTorModule"]
---

# Q: It seems like some users, when they are in the onboarding process, their tour is not connecting. It is taking a very long time and it's failing, while other users it works. I suspect that the problem might be in the tour connection cascade in the onboarding process, where it's launching an early step without reaching 100% tour connection. Maybe it's somewhere else and not there. Investigate this, and investigate it thoroughly, and try to fix it.

## Answer

Expanded vocabulary: onboarding, tor, manager, bootstrap, connect, connected, exchange, timeout, bridge, socks, progress. The intended onboarding gate waited for connected/bootstrap 100, but two timing races caused intermittent failures: relay sockets could open or fail before credential-exchange callbacks were registered, losing the event and waiting 90 seconds; stale Android Tor control-monitor generations could resolve or disrupt a newer start. Fixed terminal event replay, prompt exchange failure, generation-scoped native lifecycle handling, daemon-drop phase rollback, and delayed parallel bridge prefetch. Verified with 151 Jest suites/1248 tests, TypeScript, changed-file lint, Kotlin compilation, and a successful release APK build.

## Outcome

- Signal: useful

## Source Nodes

- TorManager
- App.tsx
- OnboardingScreen.tsx
- runCredentialExchange
- torSocket.ts
- StiqTorModule