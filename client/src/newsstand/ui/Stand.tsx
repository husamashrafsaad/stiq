/**
 * The Stand — full-bleed gesture surface of the STIQ Newsstand (design_handoff_newsstand
 * README §3; behavioural spec design_files/newsstand/app.js `wireStandGestures`, chrome from
 * `#scr-stand`/`.st-*`/`#lp-ring`).
 *
 * One procedural Cover fills the screen; the reader pages/opens/files with gestures:
 *   tap → next letter (wraps) · hold 1.3s → open · swipe ← → file · swipe ↑ → details ·
 *   swipe ↓ (deliberately heavy) → back to feed.
 *
 * Purely presentational: it owns no data and persists nothing. Every commit is a callback the
 * parent honours. Hold-to-open is ready-gated here — a non-ready slot can never be opened, only
 * shows a quiet "preparing" pill (§5 ready-gate; our bundle-download addition, not in the prototype).
 * Exact thresholds/copy/chrome trace the prototype.
 */
import React, {useEffect, useMemo, useRef, useState} from 'react';
import {
  Animated,
  Dimensions,
  Easing,
  PanResponder,
  Pressable,
  StyleSheet,
  Text,
  Vibration,
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
  type PanResponderGestureState,
} from 'react-native';
import Svg, {Circle, Path, Rect} from 'react-native-svg';
import type {Issue, Publication, BundleProgress} from '../types';
import {Cover} from './Cover';
import {T, RADIUS, FONT} from './tokens';

export interface StandSlotView {
  publication: Publication;
  issue: Issue;
  progress: BundleProgress;
}

export interface StandProps {
  /** Newest-first, ≤5; exactly one is shown at a time. */
  slots: StandSlotView[];
  /** Which slot is showing. */
  index: number;
  /** Tap advances (wraps). */
  onIndexChange: (i: number) => void;
  /** Hold-to-open — only invoked when the current slot's progress.state === 'ready'. */
  onOpen: (issueId: string) => void;
  /** Swipe-left commit — file the letter away. */
  onFile: (issueId: string) => void;
  /** Swipe-up commit — reveal the details sheet. */
  onDetails: (issueId: string) => void;
  /** Swipe-down commit (heavy) — leave the stand. */
  onExit: () => void;
  /** Empty-state "Browse the archive" (app.js `#empty-arch` → openArchive). Falls back to onExit. */
  onBrowseArchive?: () => void;
  /** Show the gesture-hint pills for 5.2s on the first-ever visit. */
  firstVisit: boolean;
}

// ── handoff §3 thresholds/timings (do not tune casually) ──────────────────────────────
const HOLD_MS = 1300; // hold 1.3s to open
const TAP_MS = 500; // a tap is <500ms with no real movement
const MOVE_TOL = 12; // >12px of travel is no longer a tap
const DIR_TOL = 14; // travel before a swipe direction locks
const FILE_COMMIT = -110; // swipe-← past −110px files
const DETAILS_FRAC = 0.34; // swipe-↑ past 34% of screen height opens details
const DOWN_COMMIT = 210; // swipe-↓ past 210px exits (deliberately far)
const DOWN_DAMP = 0.42; // swipe-↓ tracks at 0.42× (heavy)
const RING_R = 24; // radial hold-ring radius (60px box)
const RING_CIRC = 2 * Math.PI * RING_R;
const RING_SHOW_AT = 0.07; // ring appears after 7% of the hold
const EASE = Easing.bezier(0.3, 0.72, 0, 1); // global easing cubic-bezier(.3,.72,0,1)

const AnimatedCircle = Animated.createAnimatedComponent(Circle);
const clamp = (v: number, a: number, b: number): number => Math.max(a, Math.min(b, v));

type SwipeMode = 'file' | 'up' | 'down' | null;

export function Stand(props: StandProps): React.JSX.Element {
  const {slots, index, onIndexChange, onOpen, onFile, onDetails, onExit, onBrowseArchive, firstVisit} = props;

  const win = Dimensions.get('window');
  const [size, setSize] = useState<{w: number; h: number}>({w: win.width, h: win.height});

  // Cover transforms — all JS-driven (SVG/rotate can't use the native driver, and every transform
  // on one node must share a driver), so keep useNativeDriver:false throughout the cover.
  const translateX = useRef(new Animated.Value(0)).current;
  const translateY = useRef(new Animated.Value(0)).current;
  const rotate = useRef(new Animated.Value(0)).current; // degrees
  const scale = useRef(new Animated.Value(1)).current;
  const opacity = useRef(new Animated.Value(1)).current;
  const ring = useRef(new Animated.Value(0)).current; // 0..1 hold progress
  const ringXY = useRef(new Animated.ValueXY({x: 0, y: 0})).current;
  const hintOpacity = useRef(new Animated.Value(firstVisit ? 1 : 0)).current;

  // Latest props/geometry for the (once-created) gesture closures to read.
  const liveRef = useRef({slots, index, size, onIndexChange, onOpen, onFile, onDetails, onExit});
  liveRef.current = {slots, index, size, onIndexChange, onOpen, onFile, onDetails, onExit};

  // Per-gesture bookkeeping (stable object; never triggers a render).
  const g = useRef<{startT: number; moved: boolean; mode: SwipeMode; holdFired: boolean; holdActive: boolean}>({
    startT: 0,
    moved: false,
    mode: null,
    holdFired: false,
    holdActive: false,
  }).current;

  const responder = useMemo(() => {
    const currentSlot = (): StandSlotView | undefined => {
      const {slots: s, index: i} = liveRef.current;
      if (s.length === 0) {
        return undefined;
      }
      return s[((i % s.length) + s.length) % s.length];
    };

    const resetHold = (): void => {
      g.holdActive = false;
      ring.setValue(0);
      scale.setValue(1);
    };

    const cancelHold = (): void => {
      g.holdActive = false;
      ring.stopAnimation();
      Animated.timing(ring, {toValue: 0, duration: 140, easing: EASE, useNativeDriver: false}).start();
      Animated.timing(scale, {toValue: 1, duration: 160, easing: EASE, useNativeDriver: false}).start();
    };

    const fire = (): void => {
      g.holdFired = true;
      const cur = currentSlot();
      Vibration.vibrate(12);
      if (cur) {
        liveRef.current.onOpen(cur.issue.id);
      }
      resetHold();
    };

    const startHold = (locX: number, locY: number): void => {
      const {size: sz} = liveRef.current;
      const cx = clamp(locX, 44, Math.max(44, sz.w - 44));
      const cy = clamp(locY, 60, Math.max(60, sz.h - 80));
      ringXY.setValue({x: cx - 60, y: cy - 30});
      ring.setValue(0);
      g.holdFired = false;
      const cur = currentSlot();
      // Ready-gate: only a 'ready' slot arms the hold. A non-ready slot shows the preparing pill
      // instead — the hold does nothing (§5).
      if (!cur || cur.progress.state !== 'ready') {
        g.holdActive = false;
        return;
      }
      g.holdActive = true;
      Animated.timing(scale, {toValue: 0.975, duration: 180, easing: EASE, useNativeDriver: false}).start();
      Animated.timing(ring, {toValue: 1, duration: HOLD_MS, easing: Easing.linear, useNativeDriver: false}).start(
        ({finished}) => {
          if (finished && g.holdActive && !g.holdFired) {
            fire();
          }
        },
      );
    };

    const springBack = (): void => {
      Animated.parallel([
        Animated.timing(translateX, {toValue: 0, duration: 380, easing: EASE, useNativeDriver: false}),
        Animated.timing(translateY, {toValue: 0, duration: 380, easing: EASE, useNativeDriver: false}),
        Animated.timing(rotate, {toValue: 0, duration: 380, easing: EASE, useNativeDriver: false}),
      ]).start();
    };

    const commitFile = (id: string): void => {
      const w = liveRef.current.size.w;
      Animated.parallel([
        Animated.timing(translateX, {toValue: -1.2 * w, duration: 340, easing: EASE, useNativeDriver: false}),
        Animated.timing(rotate, {toValue: -7, duration: 340, easing: EASE, useNativeDriver: false}),
        Animated.timing(opacity, {toValue: 0, duration: 340, easing: EASE, useNativeDriver: false}),
      ]).start(() => {
        // Snap back to identity so the next slot the parent supplies renders clean.
        translateX.setValue(0);
        translateY.setValue(0);
        rotate.setValue(0);
        opacity.setValue(1);
        scale.setValue(1);
        liveRef.current.onFile(id);
      });
    };

    const finish = (gs: PanResponderGestureState): void => {
      const {dx, dy} = gs;
      const dt = Date.now() - g.startT;
      const mode = g.mode;
      const moved = g.moved;
      const holdFired = g.holdFired;
      g.mode = null;
      cancelHold();
      if (holdFired) {
        return;
      }
      const cur = currentSlot();
      if (mode === 'file') {
        if (dx < FILE_COMMIT && cur) {
          commitFile(cur.issue.id);
        } else {
          springBack();
        }
        return;
      }
      if (mode === 'up') {
        if (-dy > liveRef.current.size.h * DETAILS_FRAC && cur) {
          liveRef.current.onDetails(cur.issue.id);
        }
        springBack();
        return;
      }
      if (mode === 'down') {
        if (dy > DOWN_COMMIT) {
          liveRef.current.onExit();
        }
        springBack();
        return;
      }
      // No swipe locked in → treat as a tap (advance, wrapping) when there's more than one letter.
      if (!moved && dt < TAP_MS) {
        const {slots: s, index: i, onIndexChange: advance} = liveRef.current;
        if (s.length > 1) {
          advance((i + 1) % s.length);
        }
      }
    };

    return PanResponder.create({
      // Always active so an EMPTY stand still honours swipe-↓ back to the feed (the empty hint says
      // "swipe down to go back to your feed"). Hold/file/tap self-guard on slots.length below.
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (e: GestureResponderEvent) => {
        g.startT = Date.now();
        g.moved = false;
        g.mode = null;
        g.holdFired = false;
        if (liveRef.current.slots.length > 0) {
          startHold(e.nativeEvent.locationX, e.nativeEvent.locationY);
        }
      },
      onPanResponderMove: (_e: GestureResponderEvent, gs: PanResponderGestureState) => {
        const {dx, dy} = gs;
        if (!g.moved && Math.hypot(dx, dy) > MOVE_TOL) {
          g.moved = true;
          cancelHold();
        }
        if (g.moved && g.mode === null) {
          const hasSlots = liveRef.current.slots.length > 0;
          if (hasSlots && Math.abs(dx) > Math.abs(dy) && dx < -DIR_TOL) {
            g.mode = 'file';
          } else if (hasSlots && dy < -DIR_TOL) {
            g.mode = 'up';
          } else if (dy > DIR_TOL) {
            g.mode = 'down';
          }
        }
        if (g.mode === 'file') {
          const x = Math.min(0, dx);
          translateX.setValue(x);
          rotate.setValue(x * 0.02);
          translateY.setValue(0);
        } else if (g.mode === 'up') {
          translateY.setValue(dy);
          translateX.setValue(0);
          rotate.setValue(0);
        } else if (g.mode === 'down') {
          translateY.setValue(Math.max(0, dy) * DOWN_DAMP);
          translateX.setValue(0);
          rotate.setValue(0);
        }
      },
      onPanResponderRelease: (_e: GestureResponderEvent, gs: PanResponderGestureState) => finish(gs),
      onPanResponderTerminate: (_e: GestureResponderEvent, gs: PanResponderGestureState) => finish(gs),
    });
    // Closures read only stable refs (Animated values + liveRef + g), so a once-created responder
    // never goes stale.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // First-visit hint pills: shown, then fade after 5.2s.
  useEffect(() => {
    if (!firstVisit || slots.length === 0) {
      return undefined;
    }
    hintOpacity.setValue(1);
    const t = setTimeout(() => {
      Animated.timing(hintOpacity, {toValue: 0, duration: 600, easing: EASE, useNativeDriver: true}).start();
    }, 5200);
    return () => clearTimeout(t);
  }, [firstVisit, slots.length, hintOpacity]);

  const onLayout = (e: LayoutChangeEvent): void => {
    const {width, height} = e.nativeEvent.layout;
    setSize(prev => (prev.w === width && prev.h === height ? prev : {w: width, h: height}));
  };

  const rotateDeg = rotate.interpolate({inputRange: [-45, 45], outputRange: ['-45deg', '45deg']});
  const ringOffset = ring.interpolate({inputRange: [0, 1], outputRange: [RING_CIRC, 0]});
  const ringOpacity = ring.interpolate({
    inputRange: [0, RING_SHOW_AT - 0.001, RING_SHOW_AT, 1],
    outputRange: [0, 0, 1, 1],
  });

  const holdSec = (HOLD_MS / 1000).toFixed(1).replace('.0', '');
  const hints = ['tap · next', `hold ${holdSec}s · open`, 'swipe ← · file away', '↑ details · ↓ feed'];

  const empty = slots.length === 0;
  const safeIndex = empty ? 0 : ((index % slots.length) + slots.length) % slots.length;
  const current = empty ? undefined : slots[safeIndex];
  const preparing = !!current && current.progress.state !== 'ready';
  const pct =
    current && current.progress.fraction !== undefined
      ? ` ${Math.round(clamp(current.progress.fraction, 0, 1) * 100)}%`
      : '';

  return (
    <View style={styles.root} onLayout={onLayout}>
      <View style={StyleSheet.absoluteFill} {...responder.panHandlers}>
        {current ? (
          <Animated.View
            style={[
              StyleSheet.absoluteFill,
              {opacity, transform: [{translateX}, {translateY}, {rotate: rotateDeg}, {scale}]},
            ]}>
            <Cover cover={current.issue.cover} width={size.w} height={size.h} size="big" />
          </Animated.View>
        ) : (
          // ── Empty state (app.js `.st-empty`) — still inside the gesture surface so swipe-↓ exits ──
          <View style={styles.emptyWrap} pointerEvents="box-none">
            <View style={styles.emptyEnv} pointerEvents="none">
              <Svg width={32} height={32} viewBox="0 0 20 20" fill="none" stroke={T.textFaint} strokeWidth={1.6} strokeLinejoin="round">
                <Rect x={2.5} y={4.5} width={15} height={11} rx={2} />
                <Path d="M3.5 6 L10 11 L16.5 6" />
              </Svg>
            </View>
            <Text style={styles.emptyTitle}>The doormat's clear.</Text>
            <Text style={styles.emptyBody}>New letters land here as they arrive —{'\n'}everything you've read is filed away.</Text>
            <Pressable style={styles.browseBtn} onPress={onBrowseArchive ?? onExit} accessibilityRole="button">
              <Text style={styles.browseTxt}>Browse the archive</Text>
            </Pressable>
            <Text style={styles.emptyHint}>swipe down to go back to your feed</Text>
          </View>
        )}

        {/* handle bar (.st-handle) — 38×4.5, bottom 12 */}
        {!empty && <View style={styles.handle} pointerEvents="none" />}

        {/* preparing pill (ready-gate) */}
        {preparing ? (
          <View style={styles.prepWrap} pointerEvents="none">
            <View style={styles.prepPill}>
              <Text style={styles.prepTxt}>{`preparing…${pct}`}</Text>
            </View>
          </View>
        ) : null}

        {/* first-visit hint pills (.st-hints) */}
        {firstVisit && !empty ? (
          <Animated.View style={[styles.hintRow, {opacity: hintOpacity}]} pointerEvents="none">
            {hints.map(hint => (
              <View key={hint} style={styles.hintPill}>
                <Text style={styles.hintTxt}>{hint}</Text>
              </View>
            ))}
          </Animated.View>
        ) : null}

        {/* radial hold-ring at the touch point (#lp-ring) */}
        <Animated.View
          style={[styles.ringBox, {left: ringXY.x, top: ringXY.y, opacity: ringOpacity}]}
          pointerEvents="none">
          <Svg width={60} height={60} viewBox="0 0 60 60">
            <Circle cx={30} cy={30} r={RING_R} fill="rgba(0,0,0,0.28)" stroke="rgba(255,255,255,0.3)" strokeWidth={3} />
            <AnimatedCircle
              cx={30}
              cy={30}
              r={RING_R}
              stroke="#ffffff"
              strokeWidth={3.5}
              fill="none"
              strokeLinecap="round"
              strokeDasharray={RING_CIRC}
              strokeDashoffset={ringOffset}
              transform="rotate(-90 30 30)"
            />
          </Svg>
          <Text style={styles.ringLabel}>keep holding</Text>
        </Animated.View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  // #scr-stand background:#050509
  root: {...StyleSheet.absoluteFillObject, backgroundColor: '#050509'},
  // Empty state (.st-empty) — gap:10 rhythm + per-element extra margins (18/10/20/14 boundaries)
  emptyWrap: {...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32, gap: 10},
  emptyEnv: {marginBottom: 8},
  emptyTitle: {fontFamily: FONT.serif, fontSize: 21, color: T.text},
  emptyBody: {fontSize: 13, color: T.textDim, lineHeight: 13 * 1.55, textAlign: 'center'},
  browseBtn: {marginTop: 10, paddingVertical: 11, paddingHorizontal: 20, borderRadius: 999, backgroundColor: T.accent},
  browseTxt: {color: '#ffffff', fontSize: 13.5, fontWeight: '600'},
  emptyHint: {fontSize: 11, color: T.textFaint, marginTop: 4},
  // Handle (.st-handle) — 1px dark outline keeps the light bar legible over a bright cover
  handle: {position: 'absolute', bottom: 12, left: '50%', marginLeft: -19, width: 38, height: 4.5, borderRadius: 3, backgroundColor: 'rgba(255,255,255,0.42)', boxShadow: '0px 0px 0px 1px rgba(0,0,0,0.18)'},
  // Preparing pill (our ready-gate addition)
  prepWrap: {position: 'absolute', bottom: 80, left: 0, right: 0, alignItems: 'center'},
  prepPill: {paddingVertical: 6, paddingHorizontal: 12, borderRadius: RADIUS.pill, backgroundColor: 'rgba(10,10,14,0.6)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.15)'},
  prepTxt: {color: '#fff', fontFamily: FONT.mono, fontSize: 11, letterSpacing: 0.5},
  // Hint pills (.st-hints) — bottom 30, plain UI font, dark translucent pills
  hintRow: {position: 'absolute', bottom: 30, left: 0, right: 0, flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 7, paddingHorizontal: 12},
  // bg opacity nudged up (.6→.72) to compensate for RN's lack of backdrop-blur over a bright cover
  hintPill: {paddingVertical: 6, paddingHorizontal: 10, borderRadius: 999, backgroundColor: 'rgba(10,10,14,0.72)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.15)'},
  hintTxt: {color: '#fff', fontSize: 11, fontWeight: '600'},
  // Hold ring (#lp-ring) — white ring + "keep holding" label
  ringBox: {position: 'absolute', width: 120, alignItems: 'center'},
  ringLabel: {marginTop: 6, color: '#fff', fontSize: 10.5, fontWeight: '700', textShadowColor: 'rgba(0,0,0,0.7)', textShadowOffset: {width: 0, height: 1}, textShadowRadius: 6},
});
