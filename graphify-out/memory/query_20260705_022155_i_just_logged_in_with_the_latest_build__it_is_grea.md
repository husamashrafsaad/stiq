---
type: "query"
date: "2026-07-05T02:21:55.805447+00:00"
question: "I just logged in with the latest build, it is great except for one thing, I can't post! it is refusing to post. although posting tokens are being drawn, posts are not returning, rather the are failing. they are rendering optimistically with a loading bar, but they don't get posted eventuallly, rather they fail"
contributor: "graphify"
outcome: "useful"
source_nodes: ["App.tsx", "torSocket.ts", "StiqSocketModule", "RelayClient", "drawExchange.ts"]
---

# Q: I just logged in with the latest build, it is great except for one thing, I can't post! it is refusing to post. although posting tokens are being drawn, posts are not returning, rather the are failing. they are rendering optimistically with a loading bar, but they don't get posted eventuallly, rather they fail

## Answer

Expanded from original query via graph vocab: [publish, post, posting, token, wallet, blind, relay, fail, optimistic, organizer, event, websocket]. Root cause: App.tsx keeps a main feed RelayClient socket and opens a dedicated token-draw socket, but the Android StiqSocketModule previously stored only one process-global Socket/out/writer. The draw connect replaced the feed socket; the draw succeeded and then closed native transport while RelayClient still appeared connected, so blind signing spent a token and publish timed out into failed optimistic state. Fixed by assigning each createTorRelaySocket wrapper a socketId and maintaining independent native Connection objects/event routing. Regression test proves feed traffic continues after a draw socket opens and closes. Verified 1237 Jest tests, TypeScript, release Kotlin compile, and assembleRelease.

## Outcome

- Signal: useful

## Source Nodes

- App.tsx
- torSocket.ts
- StiqSocketModule
- RelayClient
- drawExchange.ts