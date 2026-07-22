/**
 * useTabSwipe — the sideways flick that steps between the top-level tabs.
 *
 * The gesture decision is a pure function (`readTabSwipe`) precisely so the thresholds can be
 * pinned here instead of only on a device. What these guard:
 *  - a vertical scroll is NEVER read as navigation (the thing that would make the feed unusable);
 *  - a horizontal drag on a chip rail is only ever claimed once it is clearly a sideways sweep, and
 *    a claimed drag that stops short leaves the reader where they were (gestures are abortable);
 *  - direction: sweeping the content LEFT moves FORWARD along the row, as on every paged UI;
 *  - a short but fast flick counts, so navigating never demands a long deliberate drag.
 */
import type {PanResponderGestureState} from 'react-native';
import {readTabSwipe} from './useTabSwipe';

/** A gesture state at rest — one finger down, nothing moved — overlaid with the case under test. */
const at = (g: Partial<PanResponderGestureState>): PanResponderGestureState =>
  ({
    numberActiveTouches: 1,
    dx: 0, dy: 0, vx: 0, vy: 0, x0: 0, y0: 0, moveX: 0, moveY: 0, stateID: 1,
    ...g,
  } as PanResponderGestureState);

describe('readTabSwipe — claiming the gesture', () => {
  it('ignores a vertical scroll however far it travels', () => {
    expect(readTabSwipe(at({dx: 0, dy: -400})).claims).toBe(false);
    // …including one that drifts sideways as thumbs do.
    expect(readTabSwipe(at({dx: 30, dy: -300})).claims).toBe(false);
  });

  it('ignores a tap and the wobble inside one', () => {
    expect(readTabSwipe(at({dx: 0, dy: 0})).claims).toBe(false);
    expect(readTabSwipe(at({dx: 6, dy: 2})).claims).toBe(false);
  });

  it('claims a clearly sideways drag in either direction', () => {
    expect(readTabSwipe(at({dx: -40, dy: 4})).claims).toBe(true);
    expect(readTabSwipe(at({dx: 40, dy: -4})).claims).toBe(true);
  });

  it('never claims a multi-touch gesture (a pinch is not navigation)', () => {
    expect(readTabSwipe(at({dx: -120, dy: 0, numberActiveTouches: 2})).claims).toBe(false);
  });
});

describe('readTabSwipe — committing on release', () => {
  it('sweeping the content LEFT goes forward, RIGHT goes back', () => {
    expect(readTabSwipe(at({dx: -90, dy: 5})).commits).toBe(1);
    expect(readTabSwipe(at({dx: 90, dy: 5})).commits).toBe(-1);
  });

  it('a claimed drag released short of the threshold changes nothing — the gesture is abortable', () => {
    const short = at({dx: -30, dy: 2, vx: 0});
    expect(short.dx).toBeGreaterThan(-60);
    expect(readTabSwipe(short).claims).toBe(true);
    expect(readTabSwipe(short).commits).toBeNull();
  });

  it('a short but fast flick commits on velocity alone', () => {
    expect(readTabSwipe(at({dx: -25, dy: 1, vx: -0.9})).commits).toBe(1);
  });

  it('a drag that curved into a vertical sweep no longer commits, however far sideways it went', () => {
    expect(readTabSwipe(at({dx: -120, dy: -300})).commits).toBeNull();
  });

  it('still commits at release, when the finger is already up (numberActiveTouches 0)', () => {
    // The on-device bug (2026-07-23): the release fires with ZERO active touches, so gating the
    // commit on `numberActiveTouches === 1` (as `claims` does) made every real swipe claim the
    // gesture and then commit to nothing. The commit must ignore the live touch count.
    expect(readTabSwipe(at({dx: -248, dy: 0, numberActiveTouches: 0})).commits).toBe(1);
    expect(readTabSwipe(at({dx: 248, dy: 0, numberActiveTouches: 0})).commits).toBe(-1);
  });
});
