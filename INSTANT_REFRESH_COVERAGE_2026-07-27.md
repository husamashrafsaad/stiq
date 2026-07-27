# Instant-refresh coverage audit — every live surface, adversarially checked (2026-07-27)

Read-only audit. No code changed. Scope: does "the refresh process is smooth and instantaneous,
[on] the feed... comments... channel posts... group chats and DMs and all the other chats" actually
hold, surface by surface, or is it true for the feed and merely assumed elsewhere?

**Headline result:** nothing in the app requires a manual pull-to-refresh to see live chat/post
content — feed, comments, channels, groups, DMs, the notification centre and the Updates/Log tab
all update from the single relay socket without user action. There is one real gap, on the feed
itself:

1. **The main feed can visually jump under a reader who is scrolled down and resting** — new/
   re-scored content is spliced live into the exact array the FlatList renders, with no
   `maintainVisibleContentPosition` and no alternative anchor, unlike the four surfaces that got
   mVCP this session. This is a *known, reasoned trade-off* in the code, not an oversight — but it
   means the "smooth" half of the requirement is not actually met on the app's primary surface once
   a reader scrolls past the top band.

A second candidate gap — the Events organizer "Manage" screen — was flagged in an earlier pass of
this audit and turned out to be **wrong on re-check** (see that section below): the actual
applications/guests/waitlist/stats roster shown on Manage reads live in-memory state on every
render, the same shape as every other MEETS surface. Only a narrower, lower-stakes piece (the
`entries` list backing the *Your Events* list screen, e.g. new/edited drafts) is genuinely
refresh-on-open only, and it is not the organizer's live-roster experience the original headline
described.

Everything else below is graded MEETS with evidence, or notes a smaller, non-headline gap.

---

## How the shared plumbing works (read once, applies to every row below)

One relay socket feeds one ingestion function, `AppRuntime.handleIncomingEvent`
(`client/src/app/AppRuntime.ts:11260`). Every incoming event — feed post, channel broadcast, group
chat message, DM gift-wrap, comment, org-config, notification-worthy kind — passes through
`notifyStoreChanged()` (`AppRuntime.ts:10941`) **first, unconditionally**, which calls
`emitDeferred()`. There is exactly one urgent/non-urgent fork, and every surface in the app rides it:

- **Urgent** (`emit(true)`, the default) — the user's own action (post/vote/comment/send/RSVP).
  Applied synchronously in `App.tsx`'s `runtime.subscribe` handler (`App.tsx:3104-3111`) —
  `setSnapshot(s)` on the next frame, always superseding a queued deferred flush
  (`cancelPendingSnapshotFlush()`).
- **Non-urgent** (`emit(false)` via `emitDeferred()`, `AppRuntime.ts:13854`) — relay-driven arrivals
  from *any* other user, on *any* surface. Throttled (`RELAY_EMIT_THROTTLE_MS`), parked while a
  scroll drag/momentum is in flight or the app is backgrounded, then coalesced into ONE
  `InteractionManager.runAfterInteractions` callback via `createDeferredSlot`
  (`client/src/app/deferredSnapshotSlot.ts`, wired at `App.tsx:344-348`) that calls `setSnapshot`.

Because this is the **one and only** ingestion→render path for every kind, "does surface X update
live" reduces to "does X's own derived state recompute from the fields in `AppSnapshot` that this
path touches" — which is what each row below actually checks, rather than re-deriving the shared
plumbing every time.

**The formerly-open wedge risk (mqt_js pegged at 100%, HANDOFF_ARTI_SESSION2 §1) is fixed in this
tree, verified by reading the code, not the handoff's claim:**
- `App.tsx:3601-3607` `handleMarkFeedSeen` is `useCallback([...cancelPendingSnapshotFlush])` — stable
  identity, and `cancelPendingSnapshotFlush` itself depends only on a ref-backed slot
  (`App.tsx:354-356`) — no render-triggered identity change.
- `MainScreen.tsx:972-976` holds the prop in a ref (`onMarkFeedSeenRef`) behind a `useCallback([])`
  wrapper (`markFeedSeen`), and the effect at `MainScreen.tsx:1021-1025` depends on `markFeedSeen`
  (stable), never on the raw `onMarkFeedSeen` prop — exactly the fix the handoff prescribed.
- The second defect (a queued non-urgent flush clobbering a fresher urgent snapshot) is also fixed:
  `App.tsx:3104-3111` cancels the pending flush on every urgent emit, and `handleMarkFeedSeen` itself
  calls `cancelPendingSnapshotFlush()` before its direct `setSnapshot` (`App.tsx:3605`) — matching
  `useRuntimeSlice.ts:106-109`'s guards, which the handoff said still needed porting down. It has
  been ported.
- **`ProgressBar.tsx`'s interaction-handle risk (flagged in my brief as "a separate agent is fixing
  this") is also already fixed**: `ProgressBar.tsx:51-56` sets `isInteraction: false` explicitly on
  its JS-driven `Animated.timing`, with a comment explaining exactly why. I checked the other two
  `Animated.loop` users in `src` (`SendProgress.tsx:54-63`, `LogScreen.tsx:408-417`) and
  `OnboardingScreen.tsx`'s two connect-screen loops (`:1337`, `:1365`) — all four use
  `useNativeDriver: true`, which makes `isInteraction` default to `false` (RN's own default), so
  none of them can hold the shared `InteractionManager` queue open. **I found no live
  interaction-handle leak in this tree.**

**Architecture note (not a current bug, a standing risk):** because every non-urgent update for
*every* surface shares the single `InteractionManager.runAfterInteractions` queue, any *future*
JS-driven animation anywhere in the app that omits `isInteraction: false` stalls feed, comments,
channels, groups, DMs and notifications simultaneously — not just its own screen. Worth a
regression test asserting this invariant (grep for `useNativeDriver: false` without a sibling
`isInteraction: false`) rather than re-discovering it per-incident, as `ProgressBar.test.tsx:57-62`
already does for one component.

---

## Per-surface verdicts

| Surface | Verdict | Live path (arrival → pixel) | Scroll-safe on arrival? |
|---|---|---|---|
| Main feed | **PARTIAL** | live, see below | **No — see Gap 1** |
| Comments / thread (open post) | MEETS | live, see below | Yes (mVCP) |
| Notification centre | MEETS | live, see below | Yes (append-safe list, no reflow of read rows) |
| Channels (broadcasts) | MEETS | live, see below | Yes (mVCP) |
| Groups (chat) | MEETS | live, see below | Yes (mVCP) |
| DMs (open conversation) | MEETS | live, see below | Yes (mVCP, inverted) |
| Spaces/Channels list (dock tab) | MEETS, minor note | live, see below | Re-sorts by recency; not mVCP-eligible, not flagged as a defect (see note) |
| Updates/Log tab (hearth + mod log) | MEETS | live, see below | N/A (not a chat stream) |
| Events — guest detail (RSVP counts) | MEETS | live, see below | N/A |
| Events — organizer Manage (applications/roster) | MEETS, one narrow note | live, see below (correction of an earlier miscall) | N/A |
| Cold-start / reconnect | MEETS (this session's fix), one asymmetry noted | see Reconnect section | — |

### Main feed — PARTIAL (instant, not smooth)

- **Path:** `handleIncomingEvent` → `notifyStoreChanged()` → `emitDeferred()` → (throttled, parked
  during scroll, coalesced) → `App.tsx` `setSnapshot` → `MainScreen`'s `feed` prop changes →
  `searched`/`arranged`/`pagedItems` `useMemo`s recompute unconditionally
  (`MainScreen.tsx:1396-1411`) → `<FeedList items={pagedItems} .../>` (`MainScreen.tsx:3391`).
- **Live-subscribed**, not focus/mount-gated: the feed tab body stays mounted (`TabLayer`,
  `MainScreen.tsx:3370-3376`), so this recompute happens whether or not the reader is looking at it.
- **Urgent vs deferred:** correct — the reader's own post/vote is urgent; everyone else's activity is
  deferred, per the shared plumbing above.
- **Scroll safety — the actual gap:** `FeedList.tsx` deliberately does **not** receive
  `maintainVisibleContentPosition`. The reasoning is explicit and correct as far as it goes
  (`ChannelView.tsx:667-669`): "a continuously RE-SCORED list, like the main feed's Hot/Rising sort,
  would defeat it." But no alternative anchor exists to replace it — `pagedItems` is recomputed from
  live `feed.items` with **no gate on scroll position**, and `onScrollBeginDrag`/`onScrollSettle`
  (`MainScreen.tsx:3404-3405`) only park emits during an **active drag/fling**
  (`AppRuntime.setScrolling`, `AppRuntime.ts:13825-13852`), not while the reader is at rest scrolled
  past the top. A background arrival that lands while the reader is stationary, three screens deep
  into the feed, is spliced into the array they're looking at immediately — for `sort: 'new'` this
  prepends at index 0 and shifts every later index down by one card's height; for Hot/Rising it can
  reorder arbitrarily. RN's ScrollView does not compensate the visible offset for either case without
  mVCP, so the reader's view shifts under them with no gesture of their own.
- **What actually ships in its place:** the "N new posts" pill (`newFeedItemCount`,
  `MainScreen.tsx:934-1025`) tracks how many items are newer than the reader's last mark and clears
  when they scroll back to the top band (`JUMP_AFTER`). This is a genuinely useful affordance for "how
  much did I miss," but it is a **counter**, not a **hold** — it does not stop `pagedItems` from
  already containing the new item and having reflowed around it. The pill's UX promise ("tap to jump
  to what's new") reads as if new content is being held back for you to fetch; it is not.
- **Why this matters for the audit:** this is precisely the "met on the feed, assumed elsewhere"
  inversion the brief warned about — except here it's inverted the other way. The feed got the
  urgent/deferred split and the pill this session; channels/groups/DMs/comments got
  `maintainVisibleContentPosition`. Neither surface got *both*, and the feed — the app's primary
  surface — is the one still missing scroll-position protection.

### Comments / open-thread — MEETS

- **Path:** any `Kind.Comment`/hybrid-comment event bumps `storeVersions.thread` (scoped to the one
  open root) → effect at `MainScreen.tsx:2085-2098` re-derives `threadNodes` via
  `InteractionManager.runAfterInteractions(() => setThreadNodes(onGetThread(postId)))`, cancelled/
  re-armed correctly on post-switch or close (`cancelled` flag + `handle.cancel()`).
- `ThreadView.tsx:173` carries `maintainVisibleContentPosition={{minIndexForVisible: 0}}`, reasoned
  correctly (comments are chronologically stable/append-only — the assumption mVCP needs, unlike the
  feed's re-scored order) and deliberately **not** paired with `removeClippedSubviews`
  (`ThreadView.tsx:174-177`; Android detaches clipped child views from the same ViewGroup
  `MaintainVisibleScrollPositionHelper` walks by index, which would silently defeat the anchor —
  confirmed as a real Android behavior, correctly avoided). Pinned by
  `ThreadView.test.tsx:62-79`.

### Notification centre — MEETS (this session's own fix, verified)

- The center used to snapshot once at open time (`MainScreen.tsx:1162-1169` documents the old bug).
  Now `notifLiveRecompute` (`MainScreen.tsx:2056-2077`) re-derives on `notifOpen` **and** on every
  signal the kinds funnel into: `feed`, `inbox`, `storeVersions.{channels,groups,identity,
  draftAccess}`, `notifUnreadCount` — via the same deferred `InteractionManager` pass as threads.
  Correctly scoped: `storeVersions.thread` is deliberately excluded (that counter is scoped to one
  open thread; the center spans every post the viewer authored).
- No reflow hazard: `NotificationsScreen` stays mounted, only its `items` prop changes, and a cache
  hit returns the same array reference so `setNotifItems` no-ops via `Object.is`
  (`MainScreen.tsx:2046-2055`).

### Channels (broadcasts) — MEETS

- `channelMsgs` is a synchronous `useMemo` keyed on `[openChannelId, storeVersions.channels]`
  (`MainScreen.tsx:1919-1921`) — recomputes every relevant snapshot, no separate deferral needed
  since the whole-tree re-render is already the deferred unit.
- Live-subscribed, not focus-only: `subscribeChannelChat` (`App.tsx:1802-1813`) opens an
  **incrementally `since`-bounded** scoped sub off the channel's own cached high-water mark (minus a
  300s overlap), falling back to `limit: COLD_FEED_LIMIT` only for a channel with no cached history
  yet. Re-opened on every reconnect via `resubscribeChannels()` (`AppRuntime.ts:4790-4794`).
- `ChannelView.tsx:670` carries `maintainVisibleContentPosition={{minIndexForVisible: 0}}`, correctly
  reasoned as safe (append-only broadcast order, unlike the feed) and correctly **not** paired with
  `removeClippedSubviews`. Pinned by `ChannelView.test.tsx:58-91`, including a dedicated regression
  test that `onContentSizeChange` never force-scrolls (a GroupView bug it once shared — see below).

### Groups (chat) — MEETS

- Same shape as channels: `groupChatSince`-based incremental resubscribe (`App.tsx:1755-1785`),
  `storeVersions.groups`-keyed synchronous recompute (`MainScreen.tsx:1937-1992`),
  `maintainVisibleContentPosition` on the FlatList (`GroupView.tsx:1653`), deliberately no
  `removeClippedSubviews` (`GroupView.tsx:1661-1666`).
- One real bug this session's own tests are guarding against, now fixed: `onContentSizeChange` used
  to call `scrollToEnd()` unconditionally on **any** content-size change (not just a new message — an
  image/gradient settling its height too), which would silently override mVCP for a reader scrolled
  into history. Now gated on `!channelFeed && !jump.showJump` (`GroupView.tsx:1681`) — confirmed fixed
  in the code, not just claimed.

### DMs (open conversation) — MEETS

- `refreshInbox()` (`AppRuntime.ts:9698-9739`) is the single ingestion point for gift-wraps: chunked
  decrypt with progressive `emitDeferred()` per chunk (so a large backlog streams rather than
  blocking), `urgent=true` only for the user's own send/react/status-flip
  (`AppRuntime.ts:9733-9738`), `emitDeferred()` (non-urgent) for everything relay-driven — consistent
  with every other surface.
- `ConversationView.tsx:368` carries `maintainVisibleContentPosition={{minIndexForVisible: 0}}` on an
  **inverted** list; `ConversationView.test.tsx:55-106` specifically pins that index 0 really is the
  newest message under the inversion (derived from data, not merely asserted) and that
  `removeClippedSubviews` is correctly absent.
- DM cold/backfill is genuinely gap-free by construction (unlike the feed): the standing `dm` sub
  carries `since: highWaterSince(...)` from the start plus `pagination` for older backfill
  (`subscriptionPlan.ts:755-768`) — there is no "newest-50-only, hope a gap-repair pass catches the
  rest" step for DMs at all.

### Spaces/Channels list (the dock's Channels tab) — MEETS, one note

- `ChListItem`'s `items` useMemo is keyed on `feedToken = storeVersions.channels:storeVersions.groups`
  (`MainScreen.tsx:4003`, consumed at `:4780`), plus `inbox` for the DM rows — recomputes live,
  re-sorts by `lastAt`, and unread badges (`spaceBadge`) update live. This directly satisfies the
  user's "channels/groups/DMs, not just comments" ask: it is driven by the identical
  `storeVersions`/`feed`/`inbox` signals as everything above, not a separate weaker mechanism.
- **Note, not a defect:** rows re-sort by recency as new activity arrives, which can move a row under
  a reader's finger while they're scrolling this specific list — the same shape of problem as the
  feed's, but on a short, low-stakes preview list rather than a stream the user is actively reading.
  I'm not scoring this a gap because (a) list-reordering-by-recency is the expected, universal
  behavior for a chat-app conversation list (WhatsApp/Signal/Telegram all do this), and (b) the user's
  stated complaint was specifically about content in a stream shifting under them mid-read, which this
  isn't. Mentioned for completeness per the audit brief's instruction to check every list that did and
  didn't get mVCP.

### Updates/Log tab (hearth, mod log, report queue) — MEETS

- `logHearth`, `modLog`, `pendingReports`, `bannedMembers`, `loggedAuthors` are all computed only
  while `tab === 'log'` (correctly cost-gated) but keyed on live signals
  (`storeVersions.config/channels/groups/identity`, or `feed` — `MainScreen.tsx:2108-2127`), so they
  recompute on every relevant snapshot while the tab is actually open. No focus-only staleness found.

### Events — guest detail screen — MEETS

- `EventDetailHost.tsx:87-89` reads `api.doc(coordinate)` / `api.live(coordinate)` / `api.myRsvp(...)`
  **synchronously on every render** (the file's own comment: "api reads are synchronous snapshots") —
  so RSVP counts and status update the instant the parent tree re-renders from any snapshot, exactly
  like channel/group data. No separate live-wiring needed because it never cached a fetch.

### Events — organizer "Manage" screen — MEETS (correcting an earlier miscall in this same audit)

**An earlier pass of this document graded this screen FAILS, calling it the second headline gap.
That verdict was wrong, and is corrected here rather than silently fixed** — the earlier text is
preserved implicitly by this replacement so the mistake and the reasoning behind the correction are
both visible.

- What the earlier pass traced was only `EventsOrganizerHost.tsx:62`'s `entries` state (populated by
  the async `refresh() → api.listEntries()`, gated on `visible` flipping true) and `bump()` (`:67-68`,
  fired only after the organizer's own write). Both of those observations are individually correct —
  `entries` really is refresh-on-open-only, with no dependency on any live signal.
- **But `entries` is not what renders the applications/RSVP roster.** The Manage screen's actual data
  — `manageVm.applications/guests/waitlist/stats` — is built in the render body itself, not from
  `entries` or any cached state, per the file's own comment at `EventsOrganizerHost.tsx:128`: "Manage
  VM (live reads each render — decisions/stats update through api + bump)". Concretely
  (`EventsOrganizerHost.tsx:130-171`): every time `managing` is set, the component calls
  `api.applications(coord)`, `api.guests(coord)`, `api.waitlist(coord)`, and `api.stats(coord)`
  **synchronously in the render body** — the exact same "live reads each render" shape this audit
  already credited `EventDetailHost` with a few sections up.
- Those four `api.*` calls are wired in `App.tsx`'s `eventsApi` `useMemo`
  (`App.tsx:3545-3548`) straight to `runtimeRef.current.eventApplicationsFor/eventGuestsFor/
  eventWaitlistFor/eventStatsFor(coord)` — reads of in-memory maps (`eventApplications`,
  `eventDecisions`, `eventWaitlists`, tallies) on the live `AppRuntime` instance, not a snapshot taken
  at open time.
- **A guest's new application arrives through the same shared plumbing as everything else in this
  document:** applications/RSVPs travel as a DM gift-wrap "event control frame". `AppRuntime.
  ingestEventFrame` (`:13176-13223`) folds an incoming `apply`/`withdraw`/`wl-join`/`wl-leave` frame
  directly into `this.eventApplications`/`this.eventWaitlists` — called from `ingestDecrypted`
  (`:9772-9776`), which runs inside `refreshInbox()` (`:9698-9739`). The relay-driven path that fires
  this (a gift-wrap arriving from someone other than the viewer, `AppRuntime.ts:11418-11438`) calls
  `refreshInbox()` with the default `urgent=false`, so it ends in `emitDeferred()` (`:9737-9738`) —
  the identical non-urgent/`emitDeferred` pipeline this document traces as universal in the shared-
  plumbing section at the top, not a separate weaker path.
- **The render actually happens:** `EventsOrganizerHost` is mounted unconditionally once opened
  (`{events && eventsOrgModal.mounted && <EventsOrganizerHost .../>}`, `MainScreen.tsx:3289`), and
  neither it, `MainScreen`, nor `AppShell` is wrapped in `React.memo`. A `setSnapshot` from the
  deferred flush therefore re-renders the whole tree, including a mounted `EventsOrganizerHost`,
  which recomputes `manageVm` from the fresh `eventApplications`/`eventWaitlists` maps on that render
  — so a guest's new application **does** appear on the open Manage screen, on the same throttled/
  InteractionManager-gated cadence as every other non-urgent arrival, not on open-only.
- **What actually is refresh-on-open-only, and is real but much narrower than the original claim:**
  the *Your Events* list screen's row metadata (title, draft/upcoming/past bucket, per-row `stats.
  pending` badge shown on the list rows) comes from `entries`, which is populated once per `visible`
  transition. If an organizer has the *list* screen open (not Manage) and a change happens that would
  move an event between buckets or change its list-row badge, that row is stale until they navigate
  away and back, or until they open Manage for that event (which re-fetches `entries` via `getEntry`
  in `openManage`, `EventsOrganizerHost.tsx:174`) — but Manage's own roster, once open, does not have
  this problem. This is a minor, low-stakes staleness (a badge count on a list row, not the roster an
  organizer is actively working from) and is not scored as a defect for the same reason the Spaces-
  list re-sort above isn't: it's a preview list, not the surface the "smooth refresh" requirement was
  actually about.
- **Lesson for future passes of this kind of audit:** verify the data source actually feeding the
  rendered rows (here, `manageVm`), not just the most obviously-named `useState`/`useEffect` pair
  (`entries`/`refresh()`) — a screen can carry both a legitimately-cached, refresh-on-open piece of
  state *and* a live-reads-each-render piece of state side by side, and grading the whole screen by
  the former without tracing the latter produces a false FAILS.

### Cold-start / reconnect — MEETS (this session's fix verified), one asymmetry noted, no analogous gap found elsewhere

- **The ~90s post-Tor-reconnect staleness bug** (Tor's `connected` branch was the one caller of
  `startRelay()` that didn't reset `relayFailureStreak`) is fixed and verified in the code: I count
  five `relayFailureStreak = 0;` reset sites in `App.tsx` (`:1875, :1910, :2013, :2784, :3041`), up
  from the pre-fix three the handoff described. Because every surface shares the **one** relay
  socket, this fix is universal — it is not a feed-only fix that channels/groups/DMs still lack; there
  is nothing per-surface to separately fix here.
- **The feed's own cold/reconnect design is asymmetric with channels/groups/DMs, but both sides are
  sound:** the feed's standing REQ is deliberately **limit-only, never `since`**, on every connect and
  reconnect (`subscriptionPlan.ts:723-733` — because khatru applies `since` to live-broadcast events
  too, which would silently drop new posts under the bound). The gap that would otherwise open on a
  reconnect (more than `COLD_FEED_LIMIT=50` events happened during the outage) is closed by an
  **automatic** NIP-77 negentropy reconciliation pass, gated only on `feedIsWarm` (cache non-empty) —
  `App.tsx:2597, :2663-2679` — which fires on **every** relay (re)connect as part of constructing the
  new `RelayClient`, not merely on manual pull-to-refresh. `NEGENTROPY_SYNC` and `SCOPED_CHANNEL_SYNC`
  both default `true` (`config.ts:47, :491`), so this path is live in the shipped default
  configuration, not just available behind a flag.
  Channels and groups don't need this mechanism at all: their scoped resubscriptions use an
  **incremental `since`** off each surface's own cached high-water mark (`App.tsx:1766-1771,
  :1806-1811`), so a reconnect only ever asks for what's genuinely new — there is no 50-event
  ceiling to miss past. DMs are the same (`subscriptionPlan.ts:756-762`). I looked specifically for
  whether `FIREHOSE_FEED_KINDS` excluding channel kinds under `SCOPED_CHANNEL_SYNC` (which it does,
  `App.tsx:2622-2629`) leaves channels uncovered by *both* mechanisms — it doesn't, because they don't
  need the negentropy mechanism in the first place.
- **I did not find** an analogous "one caller forgot to reset a shared floor" bug for any other
  surface. This class of bug is specific to backoff state shared across a single connection, and the
  one shared connection's fix covers everyone.

---

## Ordered gap list — cheapest/highest-impact first

1. **Feed scroll-position protection while resting scrolled down** (`client/src/feed/components/
   FeedList.tsx`, `client/src/app/screens/MainScreen.tsx:1400-1411` `arranged`/`pagedItems`). Highest
   impact because it's the primary surface and the one the "smooth" requirement was stated about
   first. Two directions, not mutually exclusive: (a) make the "N new posts" pill literal — hold newly
   -arrived items out of `pagedItems` while `feedScrollYRef.current > JUMP_AFTER`, splice them in only
   on return-to-top/tap, which needs no new native behavior, just gating the existing memo on the
   existing ref; or (b) for `sort: 'new'` specifically (stable append-at-top, no re-scoring), consider
   `maintainVisibleContentPosition` conditionally enabled only in that sort mode, since the re-score
   instability the current comment cites doesn't apply there. (a) is cheaper and covers Hot/Rising too.

2. **(Not a defect — corrected miscall, kept here for traceability) "Events organizer Manage screen
   doesn't live-update"** was listed here in an earlier pass, citing `client/src/events/components/
   EventsOrganizerHost.tsx:61-84, :301-323`. On re-check (see the Events — organizer "Manage" section
   above) the roster those lines feed (`entries`) is not what the Manage screen renders — the actual
   applications/guests/waitlist/stats come from `manageVm`, computed from live `api.*` reads
   (`EventsOrganizerHost.tsx:128-171`) every render, fed by `AppRuntime.eventApplicationsFor` et al.
   (`App.tsx:3545-3548`) off state that `ingestEventFrame` (`AppRuntime.ts:13176-13223`) updates as
   gift-wrapped applications/RSVPs arrive. This item is retracted, not fixed — there was nothing to
   fix. The one genuinely narrow, low-stakes residual (the *Your Events* list screen's row badges
   being refresh-on-open) is documented in that section and intentionally not re-listed here, for the
   same reason the Spaces-list re-sort below isn't: it's a preview list, not an actively-worked
   surface.

3. **(Minor, not scored as a defect above) Spaces list re-sort under a scrolling finger.** If it's ever
   worth polishing, the standard mitigation (debounce the re-sort while the list is being touched,
   same idiom as `AppRuntime.setScrolling`'s drag-park) is available for free — the runtime already
   tracks this exact signal for the feed.

4. **(Documentation only) `FeedList.tsx:91-96`'s comment** ("The feed tab body unmounts on tab
   switch...") is stale relative to the Phase 4.1 TabLayer redesign that keeps tab bodies mounted
   (`MainScreen.tsx:925-930` describes the current, different behavior). Not a functional bug — the
   one-shot `restoreOffset` logic it describes is now a safety net for rare real remounts, per the
   newer comment — but worth a one-line correction so a future reader doesn't rely on the stale
   description when reasoning about scroll-restore behavior.

---

## What I did not verify (explicitly out of scope or blocked)

- I did not run the app or jest — this was a read-only, code-level audit per the task's instructions,
  and I do not own any of the files involved (`App.tsx`, `MainScreen.tsx`, `ChannelView.tsx`,
  `GroupView.tsx`, `ConversationView.tsx`, `ThreadView.tsx`, `AppRuntime.ts` are all listed as other
  agents' active files). Everything above is a static-reading claim with a specific file:line citation
  — I did not execute anything to confirm behavior at runtime.
- I did not check the `ModeratorConsole.tsx` standalone screen (reached from outside the Log tab in
  some flows) for a similar refresh-on-open pattern to the Events host — the in-tab report queue
  (`pendingReports`, keyed on `feed`) is covered above and is live, but if `ModeratorConsole.tsx` has
  its own independent data path I did not trace it.
- I did not check `InboxList.tsx`'s standalone rendering path (`MainScreen.tsx:2394-2399`, the
  no-peer-open branch) beyond confirming it's fed the same live `inbox` array as everything else —
  didn't separately verify its own internal list props (windowing, mVCP-eligibility) since it's a
  simple non-reordering preview list, lower risk than the surfaces above.
- I did not attempt to reproduce the feed scroll-jump on device — this is a static-analysis finding
  (absence of any anchor/hold mechanism against a live-mutated array) rather than an observed repro.
