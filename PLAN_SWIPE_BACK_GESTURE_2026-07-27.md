# Swipe-right-to-go-back — design + execution plan (2026-07-27)

Branch `claude/swipe-back-gesture`, worktree `D:\w\swipeback`.

## Goal

Every full-screen pushed page can be dismissed by dragging it to the right, with the page following
the finger and settling like Telegram/WhatsApp. The gesture is the SAME action the page's `‹` button
and the Android BACK key already run — never a second, divergent exit path.

The conflicting gesture is `SwipeToReply` (drag a chat row RIGHT to reply). It moves to LEFT.

## Decisions taken (2026-07-27, with the operator)

1. **The leaving page slides off; the underlay stays put.** No parallax, no dim. One primitive, no
   gesture plumbing out into MainScreen, and modal-hosted pages feel identical to in-window ones.
2. **Editors get no swipe-back** — post composer, new-channel, event editor keep `‹` and BACK only.
   Removes every interaction between this gesture and a discard-confirm dialog, and leaves Android's
   own horizontal TextInput drag (cursor / selection handles) alone where it matters most.
3. **No RTL mirroring.** `I18nManager` appears nowhere in the codebase; chrome is not mirrored (back
   buttons stay left), so "rightward = back" holds for every locale.

## Architecture

### One gesture engine — `src/ui/SwipeBack.tsx`

`PanResponder` (this app has no `react-native-gesture-handler`, and adding it would rewrite touch
handling under ~570 Pressables) driving a **reanimated shared value**, so the settle animations run
on the UI thread even though the drag samples on the JS thread. Same division of labour that
`SwipeToReply` has shipped on chat rows.

Pure, unit-tested reducers — the shape `useTabSwipe` already proved:

| rule | value | rationale |
|---|---|---|
| CLAIM | `dx ≥ 12 && dx ≥ |dy|·1.2` | `CLAIM_DX` / `CLAIM_DOMINANCE` copied verbatim; device-tuned 2026-07-23 |
| **DECLINE** | `dx ≤ −12` disqualifies the touch permanently | a leftward-leading drag can never become swipe-back → `SwipeToReply` is safe by sign |
| FAIL | `|dy| ≥ 10` locks to vertical, permanently | `FAIL_DY`; set below CLAIM_DX so a scroll always wins its own gesture |
| TRACK | `translateX = clamp(dx, 0, width)`, 1:1 | finger-following is the whole request |
| COMMIT | `dx ≥ 0.28·width`, or `vx ≥ 0.3 && dx ≥ 40` | long drag or short flick; both abortable |
| commit anim | `withTiming(width, 180 ms, out-cubic)` → `runOnJS(onBack)` | page leaves, *then* unmounts — no dropped frame |
| abort anim | `withSpring(0, {bounciness: 0, speed: 18})` | the params `SwipeToReply` already ships |

Termination: `onPanResponderTerminationRequest → false` once granted, so a transcript FlatList cannot
steal a committed drag mid-arc. `onPanResponderTerminate` springs back.

Width comes from `useWindowDimensions()`, never a module-scope `Dimensions.get` (wrong after rotation).

The pan layer must NOT be `pointerEvents: 'box-none'` — a box-none view can never become the touch
responder, which is how the tab swipe was silently dead before 2026-07-23.

### Two consumers, because the opaque layer differs

**A. In-window pages** — channel, group, feed thread, channel post, DM, profile. These already render
through `useSubScreenSlideIn()`'s reanimated view, and *that* view is the one carrying
`backgroundColor: colors.bg`. Extend that single hook to own translateX alongside its entrance
translateY, on one shared transform. Sliding it reveals the genuine screen behind, for free.

**B. Modal-hosted pages** — Settings, Notifications, Log, … Each is an opaque Android `<Modal>` whose
root is a `SafeAreaView` colored `c.bg`. That root stays put as the backdrop; `SwipeBackView` wraps
its *children*. The revealed strip is app background. No window transparency surgery — making those
Modals transparent would disturb keyboard `adjustResize`, the status bar and the dim layer across 14
surfaces for no gain the operator asked for.

### Ownership rule

**Whoever owns the back affordance owns the swipe.** `onBack` is the same identifier the header `‹`
calls. Where a page has inner pages, that identifier already peels one level, so `GroupView` on
*manage* swipes to *chat* and `NotificationsScreen` on *settings* swipes to *list* — `back.tsx`
contract rules 1 (one press, one level) and 2 (key and button are one function) hold by construction.
If a header's `onPress` is an inline arrow function, extract it to a named callback and use that in
both places rather than duplicating the expression.

### Opt-outs

A native horizontal `ScrollView` and a `TextInput`'s selection drag do not join JS responder
negotiation, so a page-level grant wins and steals them — exactly the bug `TabRailTouchContext` was
built for. Reuse that mechanism under the honest name `SwipeOptOutContext` (`src/ui/swipeOptOut.ts`);
`useTabSwipe` re-exports the old name so no shipped rail changes. `SwipeBackView` and the sub-screen
hook each provide their own value, so a rail inside a drill-in page opts out of *that page's* swipe.

Applied to: Notifications filter chips (`NotificationsScreen.tsx:304`), Profile channel rail
(`ProfileScreen.tsx:325`), and the inline message/comment composers on otherwise-swipeable pages
(`ConversationView`, `ChannelView`, `GroupView`, `ChannelPostView`, `LogPostView`).

## Surfaces

**In (19).** Family A: channel view, group view (+ manage / add-people), new-message, feed thread
overlay, channel post view, DM conversation, profile. Family B: notifications, settings, drafts,
draft-access, moderator console, events organizer (except its `create` page), event detail, token
status, sync debug, community log, log post view, join-request preview.

**Out.** Post composer, new-channel, event editor (decision 2). **LockScreen** — a swipe-dismissible
lock screen is a security hole. Onboarding. The three tab roots: a right-swipe there is already
*previous tab*, and `useTabSwipe`'s `enabled: !tabsCovered` already fences the two gestures apart, so
they can never both fire. Every bottom sheet, centered dialog, action sheet and picker.

## Reply flip — `channels/components/primitives/SwipeToReply.tsx`

`isHorizontal` tests `−dx`; pull clamps to `[−MAX_PULL, 0]`; `armed = dx ≤ −TRIGGER`; the `↩` gutter
moves `left: 14` → `right: 14`; the icon interpolations read a negated input. Both capture- and
bubble-phase claims then only ever fire on leftward drags, making reply and swipe-back disjoint by
sign rather than by threshold.

## Verification

- New: pure-reducer tests (claim / decline / fail / commit / abort), a `SwipeBackView` render test
  driving `panHandlers`, and a `SwipeToReply` test asserting left fires and right does not.
- Must stay green: `MainScreen.tabSwipe`, `GroupView`, `ConversationView`, `NotificationsScreen`.
- Gates: `npm run typecheck`, `npm run lint`, `npm test` — full suite run **once, serially** (it is
  flaky under parallel load, and the pre-existing MainScreen teardown leak breaks narrow globs).
- Ship: `assembleRelease` at versionCode 7 / versionName "1.6", installed to SM-S918B.
