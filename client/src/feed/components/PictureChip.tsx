/**
 * PictureChip — renders an inline Stiq Picture (feed / comments / DM / channel), matching the
 * design's in-context spec.
 *
 * Idle: a quiet chip "🖼️ Label · tap to load" — no size, no specs. Tapping expands the chip into a
 * square stage (.38s cubic-bezier) with a cheap blocky placeholder + spinner + "Fetching over Tor…",
 * then paints the pixel-art. The bytes rode inline with the post (synced over Tor like everything);
 * a short deliberate delay preserves the load-on-tap feel. Once loaded, a ⤢ button appears and a
 * "double-tap to open" hint flashes; double-tapping the picture (or ⤢) opens the fullscreen viewer —
 * the only place Save PNG lives, so saving is intentional too.
 */
import React, {useEffect, useRef, useState} from 'react';
import {Animated, Easing, Image, Modal, Pressable, StyleSheet, Text, View} from 'react-native';
import {colors, radius, weight as fweight} from '../../ui/theme';
import {Icon} from '../../ui/icons';
import {getMediaService} from '../../media/mediaService';
import {subscribeRenderedMedia} from '../../media/renderedMediaCache';
import {indexedPngDataUri} from '../../media/png';
import {fmtKB, weight as pictureWeight} from '../pixelEngine';
import {decodePicture, type DecodedPicture, type InlinePicture} from '../picture';

export interface PictureChipProps {
  picture: InlinePicture;
  /** Flag the picture to channel admins (⚑ in the viewer). */
  onReport?: () => void;
}

type State = 'idle' | 'loading' | 'loaded';

/** Integer upscale so `res` big-pixels fill roughly `target` px, kept crisp (nearest-neighbour). */
function scaleFor(res: number, target: number, max = 8): number {
  return Math.max(1, Math.min(max, Math.round(target / res)));
}

export function PictureChip({picture, onReport}: PictureChipProps): React.JSX.Element {
  const [state, setState] = useState<State>('idle');
  const [decoded, setDecoded] = useState<DecodedPicture | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [width, setWidth] = useState(0);
  // Whether the stage is actively resizing (see `load` below) — used to scope a hardware texture to
  // JUST the resize, never left dangling once it settles (design gotcha: a stale rasterized layer
  // left on an Android view after a layout-changing animation renders it — and, since it sits inside
  // a FlatList row, the whole on-screen viewport — blurry until scroll forces recycling to redraw).
  const [resizing, setResizing] = useState(false);

  const stageH = useRef(new Animated.Value(0)).current;
  const hintOpacity = useRef(new Animated.Value(0)).current;
  const lastTap = useRef(0);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const stageAnim = useRef<Animated.CompositeAnimation | null>(null);
  const mounted = useRef(true);

  const label = picture.label && picture.label.trim() ? picture.label.trim() : 'Picture';

  useEffect(() => {
    // timers.current is a stable array (only pushed to, never reassigned), so capturing it here and
    // clearing it on unmount drains every timer added over the component's life.
    const t = timers.current;
    return () => {
      mounted.current = false;
      t.forEach(clearTimeout);
      stageAnim.current?.stop();
    };
  }, []);

  // When Settings clears the rendered-media cache, drop the decoded pixel-art from RAM and revert to
  // the quiet tap-to-load chip (the picture's bytes still ride inside its source event, so it can be
  // re-decoded on the next tap).
  useEffect(
    () =>
      subscribeRenderedMedia(() => {
        if (!mounted.current) return;
        stageAnim.current?.stop();
        stageH.setValue(0); // collapse the stage so a later re-tap plays the expand animation again
        setOpen(false);
        setDecoded(null);
        setState('idle');
      }),
    [stageH],
  );

  const thumbUri = decoded ? indexedPngDataUri(decoded.indices, decoded.palette, decoded.res, scaleFor(decoded.res, 640)) : null;
  // A cheap, blocky low-res placeholder painted immediately while "loading" (design's blur hint).
  const placeholderUri = decoded ? indexedPngDataUri(decoded.indices, decoded.palette, decoded.res, 1) : null;
  const viewerUri = open && decoded ? indexedPngDataUri(decoded.indices, decoded.palette, decoded.res, scaleFor(decoded.res, 720)) : null;

  const load = (): void => {
    if (state !== 'idle' || width === 0) return;
    const d = decodePicture(picture);
    if (!d) {
      setFailed(true);
      return;
    }
    setDecoded(d);
    setState('loading');
    // Expand the stage to a square over .38s (design cubic-bezier(.2,0,0,1)). `height` can't ride the
    // native driver, so this is JS-driven — it re-lays-out the row every frame. `resizing` rasterizes
    // JUST the stage to a hardware texture for that window (cheap repeated redraw of otherwise-static
    // content while it's being resized/clipped), and the `.start()` callback drops it the instant the
    // animation finishes — never left stuck on, which is what left neighbouring cards blurry.
    setResizing(true);
    stageAnim.current = Animated.timing(stageH, {toValue: width, duration: 380, easing: Easing.bezier(0.2, 0, 0, 1), useNativeDriver: false});
    stageAnim.current.start(() => {
      if (mounted.current) setResizing(false);
    });
    // A short deliberate delay keeps load-on-tap intentional (design 780 + random·480 ms).
    const t = setTimeout(() => {
      setState('loaded');
      // Flash "double-tap to open" for 2200ms.
      Animated.timing(hintOpacity, {toValue: 0.95, duration: 300, useNativeDriver: true}).start();
      const t2 = setTimeout(() => {
        Animated.timing(hintOpacity, {toValue: 0, duration: 300, useNativeDriver: true}).start();
      }, 2200);
      timers.current.push(t2);
    }, 780 + Math.random() * 480);
    timers.current.push(t);
  };

  const tryOpen = (): void => {
    const now = Date.now();
    if (now - lastTap.current < 300) setOpen(true); // double-tap
    lastTap.current = now;
  };

  const flashToast = (msg: string): void => {
    setToast(msg);
    const t = setTimeout(() => setToast(null), 1600);
    timers.current.push(t);
  };

  const savePng = async (): Promise<void> => {
    if (!decoded) return;
    const svc = getMediaService();
    if (!svc) {
      flashToast('Saving is unavailable');
      return;
    }
    try {
      const uri = indexedPngDataUri(decoded.indices, decoded.palette, decoded.res, scaleFor(decoded.res, 1024));
      await svc.savePng(uri.slice(uri.indexOf(',') + 1), label);
      flashToast('Saved to Photos');
    } catch {
      flashToast('Could not save');
    }
  };

  // ── idle / failed chip (design .pic-bar) ──
  if (state === 'idle') {
    return (
      <Pressable
        style={s.chip}
        onPress={failed ? undefined : load}
        onLayout={e => setWidth(e.nativeEvent.layout.width)}
        accessibilityLabel="picture-chip"
        disabled={failed}>
        <View style={s.tile}>
          <Icon name="🖼️" size={17} />
        </View>
        <Text style={s.chipLabel} numberOfLines={1}>
          {failed ? "Couldn't load picture" : label}
          {!failed && <Text style={s.chipDim}> · tap to load</Text>}
        </Text>
        <View style={s.go}>
          <Text style={s.goIcon}>↓</Text>
        </View>
      </Pressable>
    );
  }

  // ── loading / loaded stage (design .pic-stage) ──
  return (
    <View style={s.picWrap} onLayout={e => setWidth(e.nativeEvent.layout.width)}>
      <Animated.View style={[s.stage, {height: stageH}]} renderToHardwareTextureAndroid={resizing}>
        {/* Blocky placeholder while loading (design .pic-blur). */}
        {state === 'loading' && placeholderUri && (
          <Image source={{uri: placeholderUri}} style={s.stageImg} resizeMode="cover" blurRadius={12} />
        )}
        {state === 'loaded' && thumbUri && (
          <Pressable style={s.stageFill} onPress={tryOpen}>
            <Image source={{uri: thumbUri}} style={s.stageImg} resizeMode="cover" />
          </Pressable>
        )}
        {state === 'loading' && (
          <View style={s.loadOverlay}>
            <Spinner />
            <Text style={s.loadCap}>Fetching over Tor…</Text>
          </View>
        )}
        {state === 'loaded' && (
          <>
            <Pressable style={s.openBtn} onPress={() => setOpen(true)} hitSlop={8}>
              <Text style={s.openIcon}>⤢</Text>
            </Pressable>
            <Animated.View style={[s.hint, {opacity: hintOpacity}]} pointerEvents="none">
              <Text style={s.hintText}>double-tap to open</Text>
            </Animated.View>
          </>
        )}
      </Animated.View>

      {toast && (
        <View style={s.toastInline}>
          <Text style={s.toastText}>{toast}</Text>
        </View>
      )}

      {/* Fullscreen viewer — the only place Save PNG lives (design .viewer). */}
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <View style={s.viewer}>
          <View style={s.viewerTop}>
            <Pressable style={s.viewerX} onPress={() => setOpen(false)} hitSlop={10}>
              <Text style={s.viewerXIcon}>✕</Text>
            </Pressable>
            <Text style={s.viewerTitle} numberOfLines={1}>{label}</Text>
            <View style={{width: 38}} />
          </View>
          <View style={s.viewerMid}>{viewerUri && <Image source={{uri: viewerUri}} style={s.viewerImg} resizeMode="contain" />}</View>
          <View style={s.viewerBot}>
            <Text style={s.viewerMeta}>
              {decoded!.res}² · {decoded!.colours} colours · ≈{fmtKB(pictureWeight(decoded!.res, decoded!.colours))} · fetched over Tor
            </Text>
            <View style={s.viewerActs}>
              <Pressable style={s.saveBtn} onPress={savePng}>
                <Text style={s.saveText}>⤓ Save PNG</Text>
              </Pressable>
              {onReport && (
                <Pressable
                  style={s.reportBtn}
                  onPress={() => {
                    onReport();
                    flashToast('Report sent to admins');
                  }}>
                  <Text style={s.reportIcon}>⚑</Text>
                </Pressable>
              )}
            </View>
          </View>
          {toast && (
            <View style={s.toast}>
              <Text style={s.toastText}>{toast}</Text>
            </View>
          )}
        </View>
      </Modal>
    </View>
  );
}

/** A 0.8s spinning ring (design .pic-load .spin). */
function Spinner(): React.JSX.Element {
  const spin = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const loop = Animated.loop(Animated.timing(spin, {toValue: 1, duration: 800, easing: Easing.linear, useNativeDriver: true}));
    loop.start();
    return () => loop.stop();
  }, [spin]);
  const rotate = spin.interpolate({inputRange: [0, 1], outputRange: ['0deg', '360deg']});
  return <Animated.View style={[s.spinner, {transform: [{rotate}]}]} />;
}

const s = StyleSheet.create({
  // Idle chip (design .pic-bar): quiet, no specs.
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    paddingVertical: 11,
    paddingHorizontal: 13,
    marginTop: 4,
  },
  tile: {width: 30, height: 30, borderRadius: 8, backgroundColor: colors.accentSoft, alignItems: 'center', justifyContent: 'center'},
  chipLabel: {flex: 1, color: colors.textPrimary, fontSize: 13.5, fontWeight: fweight.semibold},
  chipDim: {color: colors.textMuted, fontWeight: fweight.medium},
  go: {width: 26, height: 26, borderRadius: 13, backgroundColor: colors.surfaceHover, alignItems: 'center', justifyContent: 'center'},
  goIcon: {color: colors.textSecondary, fontSize: 13, fontWeight: fweight.bold},

  // Stage (design .pic-stage).
  picWrap: {marginTop: 4},
  stage: {width: '100%', borderRadius: 14, overflow: 'hidden', backgroundColor: '#000'},
  stageFill: {...StyleSheet.absoluteFillObject},
  stageImg: {width: '100%', height: '100%'},
  loadOverlay: {...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', gap: 10},
  spinner: {width: 32, height: 32, borderRadius: 16, borderWidth: 3, borderColor: 'rgba(255,255,255,0.25)', borderTopColor: '#fff'},
  loadCap: {color: 'rgba(255,255,255,0.8)', fontSize: 11.5, fontWeight: fweight.semibold},
  openBtn: {
    position: 'absolute',
    right: 9,
    bottom: 9,
    width: 34,
    height: 34,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.18)',
    backgroundColor: 'rgba(0,0,0,0.42)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  openIcon: {color: '#fff', fontSize: 15},
  hint: {
    position: 'absolute',
    bottom: 11,
    alignSelf: 'center',
    backgroundColor: 'rgba(0,0,0,0.5)',
    borderRadius: radius.pill,
    paddingHorizontal: 11,
    paddingVertical: 6,
  },
  hintText: {color: '#fff', fontSize: 10.5, fontWeight: fweight.semibold},

  // Viewer (design .viewer).
  viewer: {flex: 1, backgroundColor: '#000'},
  viewerTop: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 14, paddingTop: 52, paddingBottom: 10},
  viewerX: {width: 38, height: 38, borderRadius: 19, backgroundColor: 'rgba(255,255,255,0.1)', alignItems: 'center', justifyContent: 'center'},
  viewerXIcon: {color: '#fff', fontSize: 16},
  viewerTitle: {flex: 1, textAlign: 'center', color: '#fff', fontSize: 15, fontWeight: fweight.semibold},
  viewerMid: {flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 18},
  viewerImg: {width: '100%', height: '100%'},
  viewerBot: {paddingHorizontal: 18, paddingBottom: 34, paddingTop: 16, gap: 14},
  viewerMeta: {color: 'rgba(255,255,255,0.55)', fontSize: 11.5, textAlign: 'center', letterSpacing: 0.2},
  viewerActs: {flexDirection: 'row', gap: 10},
  saveBtn: {flex: 1, backgroundColor: '#fff', borderRadius: 13, paddingVertical: 14, alignItems: 'center'},
  saveText: {color: '#111', fontSize: 14.5, fontWeight: fweight.semibold},
  reportBtn: {
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.18)',
    borderRadius: 13,
    paddingVertical: 14,
    paddingHorizontal: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  reportIcon: {color: 'rgba(255,255,255,0.8)', fontSize: 16},

  toast: {position: 'absolute', bottom: 110, alignSelf: 'center', backgroundColor: 'rgba(0,0,0,0.85)', borderRadius: radius.pill, paddingHorizontal: 16, paddingVertical: 9},
  toastInline: {marginTop: 6, alignSelf: 'flex-start', backgroundColor: 'rgba(0,0,0,0.85)', borderRadius: radius.pill, paddingHorizontal: 14, paddingVertical: 7},
  toastText: {color: '#fff', fontSize: 13, fontWeight: fweight.medium},
});
