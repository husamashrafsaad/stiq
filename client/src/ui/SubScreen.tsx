/**
 * SubScreen — full-screen drill-in overlay root (UI smoothness overhaul Phase 4.3,
 * PLAN_UI_SMOOTHNESS_OVERHAUL_2026-07-22.md).
 *
 * Sub-screens (channel view, group view, create/new-message, …) used to render as `flex: 1`
 * siblings that replaced the tab body in normal layout flow — they teleported in with no
 * transition, and they fought the always-mounted tab stage (Phase 4.1) for flex space. This
 * wrapper renders them the way the codebase's proven overlays already work (threadOverlay /
 * dmOverlay: absolute inset-0 over the root SafeAreaView, opaque background, explicit top inset)
 * and adds a light reanimated entrance: ~150 ms fade + 12 px slide-up, on the UI thread.
 *
 * Exit is deliberately instant (no `exiting`): reanimated exit animations keep an unmounting
 * subtree alive while the chrome (header/dock) is already remounting underneath, and that
 * interplay can't be device-verified this round — entering alone delivers the perceived-smoothness
 * win with none of that risk.
 */
import React from 'react';
import {StyleSheet, type StyleProp, type ViewStyle} from 'react-native';
import Animated, {
  Easing,
  withTiming,
  type EntryExitAnimationFunction,
} from 'react-native-reanimated';
import {colors} from './theme';

/** Shared entrance worklet — also applied to the bespoke overlays (thread / DM / profile) that
 * keep their own styles but should move the same way every other drill-in does. */
export const subScreenEntering: EntryExitAnimationFunction = () => {
  'worklet';
  return {
    initialValues: {opacity: 0, transform: [{translateY: 12}]},
    animations: {
      opacity: withTiming(1, {duration: 150, easing: Easing.out(Easing.quad)}),
      transform: [{translateY: withTiming(0, {duration: 150, easing: Easing.out(Easing.quad)})}],
    },
  };
};

export interface SubScreenProps {
  style?: StyleProp<ViewStyle>;
  children: React.ReactNode;
}

export function SubScreen({style, children}: SubScreenProps): React.JSX.Element {
  return (
    <Animated.View entering={subScreenEntering} style={[styles.overlay, style]}>
      {children}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  // Mirrors MainScreen's threadOverlay: cover the whole stage (whose origin already clears the iOS
  // notch — the header unmounts while any sub-screen is open, so the stage spans the root), opaque
  // so the tab body underneath never shows through, above the tab layers' z=0. The DM overlay
  // (z=15) and profile overlay (z=20) deliberately stack higher.
  overlay: {position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: colors.bg, zIndex: 10},
});
