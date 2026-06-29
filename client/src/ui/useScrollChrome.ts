/**
 * useScrollChrome — scroll-driven chrome show/hide with smooth animation.
 *
 * The chrome (compose bar + filter row) fades + slides up when the user scrolls
 * down past a threshold, and only returns when they scroll all the way back to the
 * top (offset 0) — scrolling up mid-feed does not reveal it. Uses `Animated` with
 * `useNativeDriver: true` so the animation runs on the UI thread at 60fps without
 * triggering JS re-renders on every frame.
 *
 * Hide sequence: animate opacity/translate → 0 (220ms) → unmount from DOM.
 * Show sequence: mount in DOM → animate opacity/translate → 1 (220ms).
 * This way the layout jump always coincides with the invisible state.
 */
import {useCallback, useRef, useState} from 'react';
import {
  Animated,
  Easing,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';

const HIDE_AFTER = 80;    // px scrolled down before chrome hides
const JUMP_AFTER = 240;   // px from top before the jump button appears (design .to-top threshold)
const DURATION = 220;     // animation duration in ms

export interface ScrollChrome {
  /** Animated value driving opacity (0 = hidden, 1 = visible). Pass to Animated.View. */
  chromeAnim: Animated.Value;
  /** Whether the chrome container should be in the DOM at all. */
  chromeMounted: boolean;
  /** Whether the floating jump-to-top button should be shown. */
  showJump: boolean;
  onScroll: (e: NativeSyntheticEvent<NativeScrollEvent>) => void;
}

export function useScrollChrome(): ScrollChrome {
  const chromeAnim = useRef(new Animated.Value(1)).current;
  const [chromeMounted, setChromeMounted] = useState(true);
  const [showJump, setShowJump] = useState(false);

  const lastY = useRef(0);
  const visibleRef = useRef(true);

  const setChrome = useCallback(
    (next: boolean): void => {
      if (visibleRef.current === next) return;
      visibleRef.current = next;

      if (next) {
        // Show: mount first, then fade/slide in.
        setChromeMounted(true);
        Animated.timing(chromeAnim, {
          toValue: 1,
          duration: DURATION,
          easing: Easing.out(Easing.quad),
          useNativeDriver: true,
        }).start();
      } else {
        // Hide: fade/slide out, then unmount.
        Animated.timing(chromeAnim, {
          toValue: 0,
          duration: DURATION,
          easing: Easing.in(Easing.quad),
          useNativeDriver: true,
        }).start(({finished}) => {
          if (finished) setChromeMounted(false);
        });
      }
    },
    [chromeAnim],
  );

  const onScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>): void => {
      const y = e.nativeEvent.contentOffset.y;
      const prev = lastY.current;

      // Chrome (compose bar) is only shown at the very top of the feed.
      // Scrolling up mid-feed does NOT bring it back — the user must reach the top.
      if (y <= 0) {
        setChrome(true);
      } else if (y > HIDE_AFTER) {
        setChrome(false);
      }

      const jump = y > JUMP_AFTER;
      setShowJump(s => (s === jump ? s : jump));

      lastY.current = y;
    },
    [setChrome],
  );

  return {chromeAnim, chromeMounted, showJump, onScroll};
}
