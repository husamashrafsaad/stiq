/**
 * BottomDock — the app's primary navigation (Feed · Channels · Log) as a floating, frosted pill dock
 * hovering near the bottom of the screen over the scrolling content. This is the design handoff's
 * "Floating dock" (option 1c): it replaces the old top underline tab bar. Same three destinations,
 * same handlers — only the placement and styling change.
 *
 * Design notes (design_handoff_bottom_nav):
 *  - Text-only, no icons. Fixed order Feed · Channels · Log. Exactly one item active at all times.
 *  - Frosted translucent surface (surface @ 82% alpha) so the feed reads through it. This bare-RN app
 *    has no blur library (not Expo; no @react-native-community/blur), so the translucency alone gives
 *    the "content survives" effect — there is no Gaussian blur.
 *  - Floating pill, never a full-width bar and no top hairline (that would make it a tab bar, which
 *    was explicitly the rejected option).
 *
 * Mount it once as shared chrome inside the screen's root SafeAreaView (NOT per-tab, NOT at the
 * App.tsx level) so it (a) stays put while content scrolls beneath it and (b) inherits the iOS
 * home-indicator inset for free — RN positions `absolute` children against the ancestor
 * SafeAreaView's padded box, so a flat `bottom` constant lands above the safe area on iOS, and Android
 * is not edge-to-edge here (targetSdk 34) so the same constant clears the nav bar there too.
 */
import React from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import {colors, radius, weight} from './theme';

/** The dock's bottom offset inside the root SafeAreaView (≈15px above the home indicator per spec). */
const DOCK_BOTTOM = 14;

/**
 * Vertical space a scroll surface must reserve at its bottom so its last item can scroll clear of the
 * floating dock. Every top-level scroll view (feed, channel list, log hearth) adds this to its bottom
 * padding, and the feed's jump-to-top FAB uses it as its raised `bottom` — one source of truth so the
 * dock's footprint stays consistent everywhere. = DOCK_BOTTOM (14) + dock height (~44) + breathing gap.
 */
export const BOTTOM_DOCK_CLEARANCE = 84;

export interface DockItem {
  /** Stable identity for the React key (the tab id: 'feed' | 'channels' | 'log'). */
  key: string;
  /** Visible label — also what tests press by text, so it must render as a Text's string child. */
  label: string;
  active: boolean;
  onPress: () => void;
}

export function BottomDock({items}: {items: readonly DockItem[]}): React.JSX.Element {
  return (
    // The wrapper is a full-width strip pinned to the bottom that only centres the pill; `box-none`
    // makes it transparent to touches everywhere except on the pill itself, so the feed still scrolls
    // through the empty space beside the dock.
    <View style={s.wrap} pointerEvents="box-none">
      <View style={s.dock} accessibilityRole="tablist">
        {items.map(it => (
          <Pressable
            key={it.key}
            onPress={it.onPress}
            // Item is ~34px tall; extend the touch target past the 44px minimum with invisible
            // vertical hit-slop rather than growing the visual pill.
            hitSlop={{top: 8, bottom: 8}}
            accessibilityRole="tab"
            accessibilityState={{selected: it.active}}
            accessibilityLabel={it.label}
            style={[s.item, it.active && s.itemActive]}>
            {({pressed}) => (
              <Text style={[s.label, it.active ? s.labelActive : pressed && s.labelPressed]}>
                {it.label}
              </Text>
            )}
          </Pressable>
        ))}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  wrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: DOCK_BOTTOM,
    alignItems: 'center',
  },
  dock: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    padding: 5,
    borderRadius: radius.pill,
    // Frosted: surface at 82% alpha (no blur library available — see file header).
    backgroundColor: colors.surfaceFrosted,
    borderWidth: 1,
    borderColor: colors.borderLight,
    // 0 14px 34px rgba(0,0,0,0.55) — the design's dock shadow, transcribed to RN.
    shadowColor: '#000',
    shadowOpacity: 0.55,
    shadowRadius: 34,
    shadowOffset: {width: 0, height: 14},
    elevation: 12,
  },
  item: {
    paddingVertical: 10,
    paddingHorizontal: 17,
    borderRadius: radius.pill,
  },
  itemActive: {backgroundColor: colors.accent},
  label: {fontSize: 14, lineHeight: 14, fontWeight: weight.medium, color: colors.textSecondary},
  labelActive: {color: colors.onAccent, fontWeight: weight.semibold},
  // Pressed feedback for an inactive item (the design's hover/pressed → --text).
  labelPressed: {color: colors.textPrimary},
});
