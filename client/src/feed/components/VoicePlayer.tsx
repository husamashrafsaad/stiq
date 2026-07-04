/**
 * VoicePlayer — plays an inline NIP-A0 voice message (kind 1222/1244).
 *
 * The audio rides inside the event (base64); tapping play stages it natively and plays it.
 * A static waveform (or a flat bar fallback) gives the clip a visual body.
 */
import React, {useEffect, useRef, useState} from 'react';
import {ActivityIndicator, Pressable, StyleSheet, Text, View} from 'react-native';
import type {VoiceMessage} from '../voice';
import {playVoice, stopPlayback} from '../../media/voiceRecorder';
import {colors, radius, space, type as typeScale} from '../../ui/theme';

export interface VoicePlayerProps {
  voice: VoiceMessage;
}

function fmt(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}

const BARS = 28;

export function VoicePlayer({voice}: VoicePlayerProps): React.JSX.Element {
  const [playing, setPlaying] = useState(false);
  const [busy, setBusy] = useState(false);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Cleanup timeout on unmount.
  useEffect(() => {
    return () => {
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
    };
  }, []);

  // Derive a static bar height pattern from the waveform, or a gentle default.
  const bars: number[] =
    voice.waveform && voice.waveform.length > 0
      ? Array.from({length: BARS}, (_, i) => {
          const w = voice.waveform!;
          return w[Math.floor((i / BARS) * w.length)] ?? 0.3;
        })
      : Array.from({length: BARS}, (_, i) => 0.35 + 0.45 * Math.abs(Math.sin(i * 1.1)));

  const toggle = async (): Promise<void> => {
    if (busy) return;
    if (playing) {
      setPlaying(false);
      await stopPlayback().catch(() => {});
      return;
    }
    setBusy(true);
    try {
      await playVoice(voice);
      setPlaying(true);
      // No native completion event wired; clear the indicator after the clip length.
      const ms = Math.max(1000, (voice.durationSec || 1) * 1000);
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
      timeoutRef.current = setTimeout(() => setPlaying(false), ms);
    } catch {
      setPlaying(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={s.row}>
      <Pressable style={s.playBtn} onPress={toggle} hitSlop={8}>
        {busy ? (
          <ActivityIndicator size="small" color={colors.bg} />
        ) : playing ? (
          // A crisp geometric ▮ / ▶ drawn from Views, not a font glyph, so the ink is provably
          // centered in the accent disc (a ▶/■ glyph carries its own side-bearing and sits off-centre).
          <View style={s.stopShape} />
        ) : (
          <View style={s.playTri} />
        )}
      </Pressable>
      <View style={s.waveform}>
        {bars.map((h, i) => (
          <View key={i} style={[s.bar, {height: 4 + Math.round(h * 22)}]} />
        ))}
      </View>
      <Text style={s.duration}>{fmt(voice.durationSec)}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    backgroundColor: colors.bg,
    borderRadius: radius.md,
    padding: space.sm,
    marginTop: space.xs,
  },
  playBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // Right-pointing play triangle (CSS-triangle from borders). A triangle's visual mass sits toward
  // its base, so a tiny marginLeft nudges the optical centre onto the disc centre.
  playTri: {
    width: 0,
    height: 0,
    borderTopWidth: 7,
    borderBottomWidth: 7,
    borderLeftWidth: 12,
    borderTopColor: 'transparent',
    borderBottomColor: 'transparent',
    borderLeftColor: colors.bg,
    marginLeft: 3,
  },
  stopShape: {width: 12, height: 12, borderRadius: 2, backgroundColor: colors.bg},
  waveform: {flex: 1, flexDirection: 'row', alignItems: 'center', gap: 2, height: 28},
  bar: {flex: 1, backgroundColor: colors.accent, opacity: 0.55, borderRadius: 1},
  duration: {fontSize: typeScale.caption, color: colors.textSecondary, minWidth: 34, textAlign: 'right'},
});
