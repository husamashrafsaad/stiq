# 8-point round 2 — SHIPPED; remaining: walkthrough

## JOIN-RESOLUTION FIX + JOINING-ROWS REMOVAL (2026-07-19 afternoon)

User: "when a user applies to join a private space and their request is accepted, they are not
added to it in their channels page." Root cause found by CODE analysis (user asked to stop
on-device driving): **connect-time group resubscription NEVER worked** — `onRelayConnected()` runs
at relay CONSTRUCTION (App.tsx, pre-open), and when the Tor socket actually opens,
`RelayClient.sendSubscribe()` resets `knownSubIds` to the plan's subs, silently wiping every scoped
`group:<gid>` sub registered before open (EVENTs for wiped subIds are discarded at the
`knownSubIds.has()` gate). Group state (39000-39004/9021/chat) is off-firehose, so an approved
requester never received the fresh 39002 → stuck "pending" forever. Admin devices masked it:
opening a group view subscribes on an already-open socket.

- **@6474aea** fix: new `RelayClient.onSubscribed` hook fires at the END of every
  `sendSubscribe()`; `MirrorSet.onSubscribed` forwards from the primary (or promoted) child only;
  App.tsx wires it to new `AppRuntime.onRelaySubscribed()` which now owns
  `resubscribeGroups()`/`resubscribeChannels()` (moved OUT of `onRelayConnected`, comment there
  explains why). Regression tests in RelayClient.test.ts pin both the wipe and the cure.
- **@0d06232** user decision: the "Joining… waiting for approval" rows at the top of Channels are
  REMOVED entirely (MainScreen rendering + styles; runtime pending state untouched — still drives
  the space-embed "Requested" CTA). Space now simply appears as a normal row when 39002 lands.

PUSHED (f8d755c..0d06232). Full jest 3278 passed / 0 failed. APK
`stiq-joinfix-0d06232-arm64.apk` BUILT; install PENDING (device off adb — replug + 
`adb install -r D:/stiq/stiq-joinfix-0d06232-arm64.apk`). Verify: switch to Northern Snipe →
after relay connects, Testagain / Test site / Hellooo appear as member rows.

## POST-INSTALL FIX ROUND (2026-07-19, live on-device diagnosis)

User reported "messages failing" + "requests not showing for admin" after installing round 2. Fable
drove the phone over adb + queried the relay directly; relay was CORRECT in every case (requests
stored, approvals applied, 39002/39004 fresh). Root causes were CLIENT-side, both fixed + committed:

- **@e38ed1a** `GROUP_VIEW_KINDS` lacked ALL membership kinds (39000-39004, 9000/9001/9021/9022) and
  there was NO invalidation signal for a space-key unwrap → an OPEN group view froze: approve echoes,
  optimistic approves, live requests, and freshly-unlocked sealed history all invisible until an
  unrelated write or app restart. Fix: kinds added + `_spaceKeysVersion` folded into
  `storeVersions.groups`. New `AppRuntime.groupViewInvalidation.test.ts` pins all three signals.
- **@f8d755c** channels list sorted by last readable message only → empty/sealed private spaces sank
  to lastAt 0, below week-old rows — "my private channels don't show in All". Fix: `GroupState.metaAt`
  (39000 created_at) as the recency fallback.

VERIFIED ON-DEVICE (Cedar slot, APK `stiq-round2fix-f8d755c-arm64.apk` INSTALLED): All list shows all
private spaces sorted by recency with correct member counts; join-request notification → tap lands on
Manage with the request pinned → Approve → relay settles (39002 both members) → list shows 2 members.
Also fixed this morning's dashboard deploy: files had gone to /opt/stiq/organizer but the SERVICE runs
from **/opt/stiq-organizer/issuer** — re-deployed there + restarted; consent filter genuinely live now.
Leftover: 3 stray files in /opt/stiq/organizer (rm was permission-blocked; inert, delete at will).

All 8 points fixed, committed, **PUSHED** (origin/master `a0cbce2..bbd0005`, 9 commits — if the last
push retry was still running when you read this, verify with `git log origin/master -1`; local HEAD
@bbd0005 is the truth to push). Organizer dashboard **REDEPLOYED** 2026-07-19 (files:
organizer-server.mjs, organizer-ui.js, NEW log-offer.mjs → /opt/stiq/organizer; service active) —
the deploy ACTIVATED the consent filter: private groups without a live owner offer no longer appear
in /api/discover (intended). Relay: NO deploy needed (test-only change). Full detail in memory topic
`stiq-8point-round2-2026-07-19.md`; plan at `make-an-agentic-plan-wiggly-meteor.md`.

Gates at ship: tsc 0 · full jest 3293/3294 (1 pre-existing skip) · relay `go vet`+`go test ./...`
all-green · issuer log_offer_test 7/7 · verify-deps ✓ · eslint 0 errors on touched files.

## 1. Install (device was off adb — replug the cable first)

```sh
adb install -r D:/stiq/stiq-round2-cd4d9b9-arm64.apk
```

## 2. On-device walkthrough (the 8 points)

- **#1 reactions**: fresh private channel → messages are CLEAN (no 7 default chips); configure
  reactions in space settings → exactly those chips appear; any real off-palette reaction still shows.
- **#8 dock ↑**: scroll the feed deep → ↑ bubble appears IN the dock row (collapsed: ≡ left + ↑
  right; expanded: pill + ↑ both fit, pill slightly tighter); tap ↑ → top; at top the bubble hides.
- **#3 open community**: no "Open · anyone can join" bar, no ADMIN tag per message; little gradient
  circle low-right on each post opens the author's profile; back returns to the channel.
- **#4/#5/#6 admin room**: member row shows ⋯ → bottom sheet (Promote/Demote/Transfer[confirm
  dialog]/Kick); promote/demote/kick/approve/deny all reflect INSTANTLY (revert if relay rejects);
  Transfer stays non-instant (by design).
- **#2 requests**: second identity requests to join a private space → admin gets a notifications-
  center entry ("requested to join") → tap lands directly on the Manage page with the request on
  top, no scrolling. Entry persists while the request is pending.
- **#7 log offers**: as OWNER of a private space → Manage → "Offer to community log" Switch →
  organizer dashboard picker shows it under OFFERED PRIVATE SPACES → pick it into the log → on a
  non-member device the log shows the space and tapping it opens the join-request interface.
  Toggle OFF → dashboard picker shows "⚠️ no longer offered" on the stale pick.

## Standing gotchas

`NINE_POINT_HANDOFF.md` = LAST round's walkthrough, ALSO still pending. ⚠️ operator:
PrivateGroupReadAuth stays OFF until organizer-nostr.mjs gains NIP-42 (else the dashboard loses
39000 discovery + owner verification). Accepted v1 gaps: notification tap while that group is
already open won't force-switch to Manage; owner-transfer non-optimistic. Delete THIS file when the
walkthrough passes.
