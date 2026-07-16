---
type: "query"
date: "2026-07-06T21:08:28.630317+00:00"
question: "audit whether successful enrollment can remain stuck on onboarding"
contributor: "graphify"
outcome: "useful"
source_nodes: [".completeEnrollment()", "AppShell.tsx", "resolveScreen()", "OnboardingScreen.tsx"]
---

# Q: audit whether successful enrollment can remain stuck on onboarding

## Answer

Expanded from graph vocabulary: [onboarding, enrollment, complete, snapshot, screen, runtime, session, community, shell, state, emit, refresh]. Source audit shows completeEnrollment persists credentials, sets enrolled=true, loads pubkey, updates lock state, and emits; AppShell resolveScreen then routes to lock/feed rather than onboarding. Production fresh invite STIQ-Z6B8-LGMT-LVN2 remains unused and no ADB device is attached, so no real-device request or UI transition exists to inspect. Server stays HTTP 200 at about 93 MB RSS.

## Outcome

- Signal: useful

## Source Nodes

- .completeEnrollment()
- AppShell.tsx
- resolveScreen()
- OnboardingScreen.tsx