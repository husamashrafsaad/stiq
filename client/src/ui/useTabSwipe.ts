/**
 * useTabSwipe — sideways flick navigation between the top-level tabs (Current · Spaces · Updates).
 *
 * Attach the returned `panHandlers` to the tab stage: a clearly-horizontal drag across the content
 * moves one tab along the dock's fixed order — left for the next tab, right for the previous one.
 * Built on the RN `PanResponder`, the same no-gesture-handler idiom as SwipeToReply (this app has no
 * react-native-gesture-handler dependency).
 *
 * WHY A FLICK AND NOT A DRAGGED PAGER: the three tab bodies are absolutely-stacked, lazily-mounted
 * TabLayers (only one is visible; the others are frozen and may never have mounted at all). Making
 * the content follow the finger would mean un-hiding — and, on a first swipe, MOUNTING — a whole tab
 * body mid-gesture, which is exactly the stutter the UI-smoothness work removed. So the gesture is
 * resolved on RELEASE and the switch is carried by the stage's existing transition, which slides in
 * from the side the finger swept away.
 *
 * RESPONDER NEGOTIATION (why this coexists with everything already on screen). Verified on-device
 * 2026-07-23; two non-obvious things had to be true before a swipe over the feed body worked at all:
 *  - The stage must NOT be `pointerEvents:"box-none"`. A box-none view can never become the touch
 *    responder, so its should-set handlers never even fire — the flick was silently dead. The stage
 *    is now default ("auto") and its TabLayer children still take every tap/scroll (see MainScreen).
 *  - The RELEASE check must not re-require a single active touch — at release the finger is already
 *    up (numberActiveTouches === 0), so gating the commit on `=== 1` claimed every swipe and then
 *    committed to nothing. `readTabSwipe` keeps that gate on `claims` (mid-drag) only, not `commits`.
 *  - It claims in the BUBBLING phase (`onMoveShouldSetPanResponder`), not capture. The tab's FlatList
 *    is a VERTICAL list, so it ignores a horizontal drag natively and the move bubbles up to the
 *    stage uncontested; bubbling also means any DEEPER JS responder (e.g. a SwipeToReply row) still
 *    wins first, which capture would have steamrolled.
 *  - Vertical scrolling is untouched: a vertical drag fails the dominance test, the stage declines,
 *    and the move stays with the FlatList. A single finger only, so a pinch is never navigation.
 *  - THE TRADEOFF: a horizontal chip rail (the feed sort/tag rail, a wide table) scrolls NATIVELY,
 *    which does not participate in JS responder negotiation — so a JS grant steals the drag from it
 *    in either phase, and dragging such a rail changes tab instead of scrubbing. Its chips stay
 *    tappable, and inside an opened post/channel the stage swipe is disabled (covered) so tables
 *    there scrub normally. This is the accepted price of "swipe almost anywhere" (user ask,
 *    2026-07-23); carving the rails back out needs each to claim its own horizontal JS responder.
 */
import {useRef} from 'react';
import {PanResponder, type GestureResponderHandlers, type PanResponderGestureState} from 'react-native';

/** Sideways travel (px) at which the stage CLAIMS the drag. Low enough to feel responsive, high
 *  enough that the horizontal wobble in a vertical scroll or a tap never trips it. */
const CLAIM_DX = 18;
/** How much more horizontal than vertical the drag must be to count as a sideways gesture at all. */
const DOMINANCE = 1.8;
/** Travel (px) that COMMITS the switch on release — a claimed drag that stops short simply does
 *  nothing, so the reader can always back out of a gesture they didn't mean. */
const COMMIT_DX = 60;
/** …or a shorter but decisive flick, measured in px/ms at release. */
const COMMIT_VX = 0.3;

/** +1 = next tab (the finger swept LEFT), -1 = previous tab (the finger swept RIGHT). */
export type SwipeDirection = 1 | -1;

/**
 * The whole gesture decision as one pure function — the responder below is a thin shell over it, so
 * the thresholds are covered by unit tests rather than only by hand on a device.
 *
 *  `claims`  — sideways enough to take the gesture from the surface underneath.
 *  `commits` — that, AND decisive enough at release to actually change tab (far enough, or a short
 *              flick thrown fast enough). Null means "let go without moving anywhere".
 */
export function readTabSwipe(g: PanResponderGestureState): {claims: boolean; commits: SwipeDirection | null} {
  const horizontal = Math.abs(g.dx) > Math.abs(g.dy) * DOMINANCE;
  const farEnough = Math.abs(g.dx) >= CLAIM_DX;
  // CLAIMS — asked mid-drag while the finger is DOWN: take the gesture off the surface underneath
  // once it is a clearly-horizontal, single-finger sweep.
  const claims = g.numberActiveTouches === 1 && farEnough && horizontal;
  // COMMITS — asked at RELEASE, when the finger is already up so numberActiveTouches is 0. This must
  // NOT re-check the touch count: the release always fires with zero active touches, so gating it on
  // `=== 1` (as `claims` does) rejected every real swipe — the drag claimed the gesture and then
  // committed to nothing. The single-finger requirement was already enforced when the drag claimed;
  // here we only re-confirm it stayed horizontal and ask whether it was decisive (far, or flicked
  // fast) enough to actually change tab.
  const decisive = Math.abs(g.dx) >= COMMIT_DX || Math.abs(g.vx) >= COMMIT_VX;
  const commits = horizontal && farEnough && decisive ? (g.dx < 0 ? 1 : -1) : null;
  return {claims, commits};
}

export function useTabSwipe({
  enabled,
  onSwipe,
}: {
  /** False while an opaque surface covers the stage (a drill-in sub-screen, a full-screen modal) —
   *  a swipe under an open post must not teleport the reader to another tab. */
  enabled: boolean;
  onSwipe: (direction: SwipeDirection) => void;
}): GestureResponderHandlers {
  // PanResponder.create captures its callbacks ONCE (the responder must survive a whole gesture, so
  // it cannot be rebuilt per render). Live values therefore go through refs, or the handlers would
  // forever see the props from first mount.
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const onSwipeRef = useRef(onSwipe);
  onSwipeRef.current = onSwipe;

  const responder = useRef(
    PanResponder.create({
      // Bubbling claim: the tab's vertical FlatList ignores a horizontal drag, so the move bubbles up
      // to the stage. Gated on the dominance test, so a vertical scroll is never taken from the list.
      onMoveShouldSetPanResponder: (_e, g) => enabledRef.current && readTabSwipe(g).claims,
      // Nothing above the stage wants this gesture, and letting an ancestor reclaim it mid-drag
      // would silently drop the swipe — but yielding is the safe default if one ever does.
      onPanResponderTerminationRequest: () => true,
      onPanResponderRelease: (_e, g) => {
        // Re-read at release: a claimed drag that curved into a vertical sweep is not a tab gesture
        // any more, however far sideways it happened to travel.
        const direction = enabledRef.current ? readTabSwipe(g).commits : null;
        if (direction) onSwipeRef.current(direction);
      },
    }),
  ).current;

  return responder.panHandlers;
}
