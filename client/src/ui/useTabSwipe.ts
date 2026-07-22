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
 * RESPONDER NEGOTIATION (why this coexists with everything already on screen):
 *  - It claims in the BUBBLING phase only (never `…Capture`), so any child that wants the gesture
 *    wins first. The horizontal chip rails — the feed's tag rail, the Spaces filter track, the Log's
 *    filter row — are native horizontal ScrollViews that intercept their own drags, so scrubbing a
 *    rail scrolls the rail and never flips a tab.
 *  - Vertical scrolling is untouched: a vertical drag fails the dominance test here, and the feed's
 *    FlatList intercepts it natively long before this responder would be consulted.
 *  - A single finger only, so a two-finger gesture over an image is never read as navigation.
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
  const claims =
    g.numberActiveTouches === 1 &&
    Math.abs(g.dx) >= CLAIM_DX &&
    Math.abs(g.dx) > Math.abs(g.dy) * DOMINANCE;
  const decisive = Math.abs(g.dx) >= COMMIT_DX || Math.abs(g.vx) >= COMMIT_VX;
  return {claims, commits: claims && decisive ? (g.dx < 0 ? 1 : -1) : null};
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
