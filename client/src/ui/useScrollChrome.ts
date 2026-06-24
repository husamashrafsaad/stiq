/**
 * useScrollChrome — scroll-driven chrome show/hide with smooth animation.
 *
 * The chrome (compose bar + filter row) fades + slides up when the user scrolls
 * down past a threshold, and slides back when they scroll up. Uses `Animated` with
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
const REVEAL_DELTA = 16;  // px of upward scroll needed to reveal chrome
const JUMP_AFTER = 600;   // px from top before the jump button appears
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

      if (y > prev && y > HIDE_AFTER) {
        setChrome(false);
      } else if (y < prev - REVEAL_DELTA || y <= 0) {
        setChrome(true);
      }

      const jump = y > JUMP_AFTER;
      setShowJump(s => (s === jump ? s : jump));

      lastY.current = y;
    },
    [setChrome],
  );

  return {chromeAnim, chromeMounted, showJump, onScroll};
}
