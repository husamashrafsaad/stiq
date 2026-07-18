/**
 * BottomDock — the app's primary navigation (Feed · Channels · Log) as a FLUID BUBBLE dock: a small
 * ≡ circle anchored toward the bottom-LEFT that, when tapped, springs open an extension pill
 * carrying the tab items; tapping it again tucks the pill back into the bubble. This evolves the
 * earlier centred floating pill (design_handoff_bottom_nav option 1c) per user direction:
 *
 *  - COLLAPSED: only the bubble (three-bar ≡ glyph) shows — maximum content space.
 *  - EXPANDED: the pill extends to the RIGHT of the bubble; the ACTIVE tab is always the LEFTMOST
 *    item (nearest the bubble), so the current place reads first.
 *  - Tapping a tab switches to it AND persists it as the user's default (dockPrefs — the app opens
 *    on it next launch). The open/collapsed state is remembered across launches too; first run
 *    defaults to EXPANDED so the tabs are discoverable.
 *  - Both bubble and pill keep the dark surface + faint identity aurora treatment (the Log hearth's
 *    blue/violet/pink radial washes at low opacity) with the light hairline + lifted shadow.
 *
 * Mount once as shared chrome inside the screen's root SafeAreaView (NOT per-tab, NOT at App.tsx
 * level) so it stays put while content scrolls beneath and inherits the iOS home-indicator inset
 * (absolute children position against the SafeAreaView's padded box; Android is not edge-to-edge
 * here, targetSdk 34, so the same flat bottom constant clears the nav bar there too).
 *
 * The expand/collapse is transform+opacity only on the native driver (mount-before-show,
 * animate-then-unmount-on-hide — the useScrollChrome pattern), and the dock is a root-level SIBLING
 * of the content: it must never become an Animated ancestor of the feed subtree (documented hang).
 */
import React, {useEffect, useRef, useState} from 'react';
import {Animated, Easing, Pressable, StyleSheet, Text, View} from 'react-native';
import Svg, {Defs, RadialGradient, Rect, Stop} from 'react-native-svg';
import {colors, radius, weight} from './theme';
import {dockOpenPref, ensureDockPrefsLoaded, setDockDefaultTab, setDockOpenPref, type DockTab} from '../app/dockPrefs';

/** The dock's bottom offset inside the root SafeAreaView — lifted well off the bottom edge so the
 *  bubble sits inside the natural thumb arc rather than down in the gesture-bar zone. */
const DOCK_BOTTOM = 30;

/** Bubble diameter — an easy left-thumb target, matching the pill's height. */
const BUBBLE_SIZE = 52;

/**
 * Vertical space a scroll surface must reserve at its bottom so its last item can scroll clear of
 * the floating dock. Every top-level scroll surface (feed, channel list, log hearth) adds this to
 * its bottom padding, and the feed's jump-to-top FAB uses it as its raised `bottom` — one source of
 * truth so the dock's footprint stays consistent everywhere. Kept at the EXPANDED footprint
 * (= DOCK_BOTTOM + pill height + breathing gap) regardless of collapse state, so content padding
 * never jumps when the dock opens.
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

/** The shared identity-aurora wash (Log-hearth blue/violet/pink), clipped to its container. The id
 *  prefix keeps the bubble's and pill's gradient defs distinct (react-native-svg ids are global). */
function AuroraWash({idPrefix}: {idPrefix: string}): React.JSX.Element {
  return (
    <View style={s.auroraFill} pointerEvents="none">
      <Svg width="100%" height="100%">
        <Defs>
          <RadialGradient id={`${idPrefix}1`} cx="16%" cy="35%" rx="70%" ry="140%">
            <Stop offset="0" stopColor="#7cb2ff" stopOpacity={0.24} />
            <Stop offset="1" stopColor="#7cb2ff" stopOpacity={0} />
          </RadialGradient>
          <RadialGradient id={`${idPrefix}2`} cx="52%" cy="14%" rx="55%" ry="140%">
            <Stop offset="0" stopColor="#b89aff" stopOpacity={0.2} />
            <Stop offset="1" stopColor="#b89aff" stopOpacity={0} />
          </RadialGradient>
          <RadialGradient id={`${idPrefix}3`} cx="88%" cy="74%" rx="72%" ry="150%">
            <Stop offset="0" stopColor="#f472b6" stopOpacity={0.12} />
            <Stop offset="1" stopColor="#f472b6" stopOpacity={0} />
          </RadialGradient>
        </Defs>
        <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${idPrefix}1)`} />
        <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${idPrefix}2)`} />
        <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${idPrefix}3)`} />
      </Svg>
    </View>
  );
}

const isDockTab = (key: string): key is DockTab =>
  key === 'feed' || key === 'channels' || key === 'log';

export function BottomDock({items}: {items: readonly DockItem[]}): React.JSX.Element {
  // Collapsed/expanded, seeded from the persisted pref's synchronous mirror (defaults to open on a
  // truly fresh install — discoverability, and MainScreen's tab-press tests find the labels).
  const [open, setOpen] = useState(() => dockOpenPref());
  // Mount-before-show / animate-then-unmount-on-hide, so the pill never pops in or out.
  const [bodyMounted, setBodyMounted] = useState(open);
  const expand = useRef(new Animated.Value(open ? 1 : 0)).current;

  // Re-sync once the persisted pref finishes hydrating (a cold start can render before the
  // AsyncStorage read lands). No-op when it matches — the common case.
  useEffect(() => {
    let alive = true;
    void ensureDockPrefsLoaded().then(() => {
      if (!alive) return;
      const persisted = dockOpenPref();
      setOpen(prev => {
        if (prev === persisted) return prev;
        expand.setValue(persisted ? 1 : 0);
        setBodyMounted(persisted);
        return persisted;
      });
    });
    return () => {
      alive = false;
      expand.stopAnimation();
    };
  }, [expand]);

  const toggle = (): void => {
    const next = !open;
    setOpen(next);
    void setDockOpenPref(next);
    if (next) {
      setBodyMounted(true);
      Animated.spring(expand, {toValue: 1, useNativeDriver: true, bounciness: 0, speed: 18}).start();
    } else {
      Animated.timing(expand, {
        toValue: 0,
        duration: 150,
        easing: Easing.in(Easing.quad),
        useNativeDriver: true,
      }).start(({finished}) => {
        if (finished) setBodyMounted(false);
      });
    }
  };

  // The ACTIVE tab always sits leftmost in the pill (nearest the bubble); the rest keep their
  // given order. Stable — no churn while active doesn't change.
  const ordered = [...items.filter(i => i.active), ...items.filter(i => !i.active)];

  // Emerge from the bubble: fade + slide out of it. Transform/opacity only (native driver).
  const bodyStyle = {
    opacity: expand,
    transform: [{translateX: expand.interpolate({inputRange: [0, 1], outputRange: [-14, 0]})}],
  };

  return (
    // Full-width strip pinned to the bottom; `box-none` keeps it transparent to touches everywhere
    // except the bubble/pill, so content still scrolls through the empty space beside the dock.
    <View style={s.wrap} pointerEvents="box-none">
      <Pressable
        onPress={toggle}
        hitSlop={{top: 10, bottom: 10, left: 10, right: 6}}
        accessibilityRole="button"
        accessibilityLabel="Navigation menu"
        accessibilityState={{expanded: open}}
        style={s.bubble}>
        <AuroraWash idPrefix="stiqDockBub" />
        {/* The ≡ glyph: three crisp bars (drawn, not a font glyph, so weight/spacing are exact). */}
        <View style={s.menuGlyph} pointerEvents="none">
          <View style={s.menuBar} />
          <View style={s.menuBar} />
          <View style={s.menuBar} />
        </View>
      </Pressable>
      {bodyMounted && (
        <Animated.View style={[s.dock, bodyStyle]} accessibilityRole="tablist">
          <AuroraWash idPrefix="stiqDockAu" />
          {ordered.map(it => (
            <Pressable
              key={it.key}
              onPress={() => {
                it.onPress();
                if (isDockTab(it.key)) void setDockDefaultTab(it.key);
              }}
              // The pill is deliberately compact; generous invisible hit-slop keeps every item an
              // easy thumb target without bloating the visual size.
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
        </Animated.View>
      )}
    </View>
  );
}

/** Shared chrome for both the bubble and the pill: dark surface, light hairline, lifted shadow. */
const chrome = {
  borderWidth: 1,
  borderColor: 'rgba(255,255,255,0.1)',
  shadowColor: '#000',
  shadowOpacity: 0.4,
  shadowRadius: 26,
  shadowOffset: {width: 0, height: 12},
  elevation: 10,
  backgroundColor: colors.surface,
} as const;

const s = StyleSheet.create({
  wrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: DOCK_BOTTOM,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
  },
  bubble: {
    ...chrome,
    width: BUBBLE_SIZE,
    height: BUBBLE_SIZE,
    borderRadius: BUBBLE_SIZE / 2,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'visible',
  },
  menuGlyph: {gap: 4, alignItems: 'center'},
  menuBar: {width: 17, height: 2, borderRadius: 1, backgroundColor: colors.textPrimary, opacity: 0.85},
  dock: {
    ...chrome,
    marginLeft: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    padding: 6,
    borderRadius: radius.pill,
    overflow: 'visible',
  },
  // The aurora layer: absolutely fills its container and clips itself to the rounded shape. A large
  // radius clips correctly for both the pill and the circle (the circle's own radius is smaller).
  auroraFill: {...StyleSheet.absoluteFillObject, borderRadius: radius.pill, overflow: 'hidden'},
  item: {
    paddingVertical: 10,
    paddingHorizontal: 18,
    borderRadius: radius.pill,
  },
  // Selected = a soft glass chip on the dark aurora, for an unmistakable "you are here".
  itemActive: {backgroundColor: 'rgba(255,255,255,0.12)'},
  // Muted light label on the dark aurora; centred both ways (includeFontPadding:false drops
  // Android's asymmetric font padding so the word doesn't sit high in the pill).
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
