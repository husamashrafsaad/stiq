/**
 * BottomDock — the app's primary navigation (Feed · Channels · Log) as a floating pill dock hovering
 * over the scrolling content, near (but lifted off) the bottom of the screen. This is the design
 * handoff's "Floating dock" (option 1c): it replaces the old top underline tab bar. Same three
 * destinations, same handlers — only the placement and styling change.
 *
 * Design notes (design_handoff_bottom_nav + on-device iteration):
 *  - Text-only, no icons. Fixed order Feed · Channels · Log. Exactly one item active at all times.
 *  - Background is a DARK surface carrying the same faint identity aurora as the Log tab's hearth wash
 *    (react-native-svg — blue / violet / pink radial gradients at low opacity over the dark surface),
 *    NOT a bright opaque colour slab. The tint reads as a subtle luminous shimmer, not a light block;
 *    the pill still sits opaque over the content (content scrolls past it, not through it).
 *  - A generous, lifted pill (never a full-width bar, no top hairline — that would make it a tab bar,
 *    the rejected option). Raised off the bottom edge and sized for an easy thumb target.
 *
 * Mount it once as shared chrome inside the screen's root SafeAreaView (NOT per-tab, NOT at the
 * App.tsx level) so it (a) stays put while content scrolls beneath it and (b) inherits the iOS
 * home-indicator inset for free — RN positions `absolute` children against the ancestor
 * SafeAreaView's padded box, so a flat `bottom` constant lands above the safe area on iOS, and Android
 * is not edge-to-edge here (targetSdk 34) so the same constant clears the nav bar there too.
 */
import React from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import Svg, {Defs, RadialGradient, Rect, Stop} from 'react-native-svg';
import {colors, radius, weight} from './theme';

/** The dock's bottom offset inside the root SafeAreaView — lifted well off the bottom edge so the
 *  pill sits inside the natural thumb arc rather than down in the gesture-bar zone. */
const DOCK_BOTTOM = 30;

/**
 * Vertical space a scroll surface must reserve at its bottom so its last item can scroll clear of the
 * floating dock. Every top-level scroll view (feed, channel list, log hearth) adds this to its bottom
 * padding, and the feed's jump-to-top FAB uses it as its raised `bottom` — one source of truth so the
 * dock's footprint stays consistent everywhere. = DOCK_BOTTOM (30) + dock height (~50) + breathing gap.
 */
export const BOTTOM_DOCK_CLEARANCE = 100;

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
        {/* Faint identity aurora — the same blue/violet/pink radial washes as the Log hearth, at low
            opacity over the dark surface. Clipped to the pill, purely decorative + non-interactive. */}
        <View style={s.auroraFill} pointerEvents="none">
          <Svg width="100%" height="100%">
            <Defs>
              <RadialGradient id="stiqDockAu1" cx="16%" cy="35%" rx="70%" ry="140%">
                <Stop offset="0" stopColor="#7cb2ff" stopOpacity={0.24} />
                <Stop offset="1" stopColor="#7cb2ff" stopOpacity={0} />
              </RadialGradient>
              <RadialGradient id="stiqDockAu2" cx="52%" cy="14%" rx="55%" ry="140%">
                <Stop offset="0" stopColor="#b89aff" stopOpacity={0.2} />
                <Stop offset="1" stopColor="#b89aff" stopOpacity={0} />
              </RadialGradient>
              <RadialGradient id="stiqDockAu3" cx="88%" cy="74%" rx="72%" ry="150%">
                <Stop offset="0" stopColor="#f472b6" stopOpacity={0.12} />
                <Stop offset="1" stopColor="#f472b6" stopOpacity={0} />
              </RadialGradient>
            </Defs>
            <Rect x="0" y="0" width="100%" height="100%" fill="url(#stiqDockAu1)" />
            <Rect x="0" y="0" width="100%" height="100%" fill="url(#stiqDockAu2)" />
            <Rect x="0" y="0" width="100%" height="100%" fill="url(#stiqDockAu3)" />
          </Svg>
        </View>
        {items.map(it => (
          <Pressable
            key={it.key}
            onPress={it.onPress}
            // The pill is deliberately compact; generous invisible hit-slop keeps every item an easy
            // thumb target without bloating the visual size.
            hitSlop={{top: 12, bottom: 12, left: 4, right: 4}}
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
    gap: 4,
    padding: 6,
    borderRadius: radius.pill,
    // Faint light hairline so the dark pill has a defined edge over the dark feed behind it.
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.1)',
    // Floated: soft drop shadow so the pill reads as hovering over the content.
    shadowColor: '#000',
    shadowOpacity: 0.4,
    shadowRadius: 26,
    shadowOffset: {width: 0, height: 12},
    elevation: 10,
    // Dark surface base; the identity aurora washes paint over it (visible for the border-radius
    // sliver / if SVG fails too). Matches the Log hearth's dark-surface-plus-faint-wash treatment.
    backgroundColor: colors.surface,
    overflow: 'visible',
  },
  // The aurora layer: absolutely fills the dock and clips itself to the pill radius.
  auroraFill: {...StyleSheet.absoluteFillObject, borderRadius: radius.pill, overflow: 'hidden'},
  item: {
    paddingVertical: 10,
    paddingHorizontal: 18,
    borderRadius: radius.pill,
  },
  // Selected = a soft glass chip on the dark aurora, for an unmistakable "you are here".
  itemActive: {backgroundColor: 'rgba(255,255,255,0.12)'},
  // Muted light label on the dark aurora; centred both ways (includeFontPadding:false drops Android's
  // asymmetric font padding so the word doesn't sit high in the pill).
  label: {
    fontSize: 14.5,
    lineHeight: 18,
    fontWeight: weight.semibold,
    color: colors.textSecondary,
    textAlign: 'center',
    textAlignVertical: 'center',
    includeFontPadding: false,
  },
  labelActive: {color: colors.textPrimary},
  // Pressed feedback for an inactive item — brighten toward the active colour.
  labelPressed: {color: colors.textPrimary},
});
