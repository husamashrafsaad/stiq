/**
 * useScrollChrome — shared scroll behaviour for long lists.
 *
 * Tracks scroll direction to hide "chrome" (e.g. the composer + filter bars) when the user
 * scrolls down and reveal it again after a meaningful scroll up, and reports when a
 * jump-to-edge button should appear (you've scrolled far from the top).
 *
 * Visibility changes are wrapped in a LayoutAnimation so the bars collapse/expand and the
 * list reflows smoothly instead of snapping.
 */
import {useCallback, useRef, useState} from 'react';
import {
  LayoutAnimation,
  Platform,
  UIManager,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';

const HIDE_AFTER = 80; // px scrolled down before chrome hides
const REVEAL_DELTA = 16; // px of upward scroll needed to reveal chrome again
const JUMP_AFTER = 600; // px from top before the jump button appears

// LayoutAnimation must be opted into on Android (Paper renderer).
if (
  Platform.OS === 'android' &&
  UIManager.setLayoutAnimationEnabledExperimental
) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

// A gentle slide+fade: siblings ease into their new position while the bar fades in/out.
const CHROME_ANIM: typeof LayoutAnimation.Presets.easeInEaseOut = {
  duration: 220,
  create: {type: 'easeInEaseOut', property: 'opacity'},
  update: {type: 'easeInEaseOut'},
  delete: {type: 'easeInEaseOut', property: 'opacity'},
};

export interface ScrollChrome {
  /** Whether the hideable chrome (bars) should be shown. */
  chromeVisible: boolean;
  /** Whether the floating jump-to-top/latest button should be shown. */
  showJump: boolean;
  onScroll: (e: NativeSyntheticEvent<NativeScrollEvent>) => void;
}

export function useScrollChrome(): ScrollChrome {
  const [chromeVisible, setChromeVisible] = useState(true);
  const [showJump, setShowJump] = useState(false);
  const lastY = useRef(0);
  // Mirror of chromeVisible for the scroll closure, so we animate only on an actual flip.
  const visibleRef = useRef(true);

  const setChrome = useCallback((next: boolean) => {
    if (visibleRef.current === next) return;
    visibleRef.current = next;
    LayoutAnimation.configureNext(CHROME_ANIM);
    setChromeVisible(next);
  }, []);

  const onScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>): void => {
      const y = e.nativeEvent.contentOffset.y;
      const prev = lastY.current;

      if (y > prev && y > HIDE_AFTER) {
        // Scrolling down, past the threshold — hide chrome.
        setChrome(false);
      } else if (y < prev - REVEAL_DELTA || y <= 0) {
        // Meaningful scroll up (or back to top) — reveal chrome.
        setChrome(true);
      }

      const jump = y > JUMP_AFTER;
      setShowJump(s => (s === jump ? s : jump));

      lastY.current = y;
    },
    [setChrome],
  );

  return {chromeVisible, showJump, onScroll};
}
