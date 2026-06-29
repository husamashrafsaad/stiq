/**
 * VoiceComposer — record + send a NIP-A0 voice message (inline audio).
 *
 * Tap record → speak → stop → preview/send. Enforces the clip-length cap (auto-stops). Only
 * mounted when the organizer allows voice (snapshot.allowVoice).
 */
import React, {useEffect, useRef, useState} from 'react';
import {ActivityIndicator, Modal, Pressable, StyleSheet, Text, View} from 'react-native';
import type {VoiceMessage} from '../voice';
import {MAX_VOICE_SECONDS} from '../voice';
import {startRecording, stopRecording, cancelRecording} from '../../media/voiceRecorder';
import {VoicePlayer} from './VoicePlayer';
import {colors, radius, space, type as typeScale} from '../../ui/theme';
import {Icon} from '../../ui/icons';

export interface VoiceComposerProps {
  visible: boolean;
  onClose: () => void;
  onSend: (voice: VoiceMessage) => Promise<void> | void;
}

type Phase = 'idle' | 'recording' | 'recorded' | 'sending';

export function VoiceComposer({visible, onClose, onSend}: VoiceComposerProps): React.JSX.Element {
  const [phase, setPhase] = useState<Phase>('idle');
  const [elapsed, setElapsed] = useState(0);
  const [clip, setClip] = useState<VoiceMessage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  const clearTimer = (): void => {
    if (timer.current) {
      clearInterval(timer.current);
      timer.current = null;
    }
  };

  // Reset everything whenever the sheet is dismissed.
  useEffect(() => {
    if (!visible) {
      clearTimer();
      void cancelRecording().catch(() => {});
      setPhase('idle');
      setElapsed(0);
      setClip(null);
      setError(null);
    }
  }, [visible]);

  const finish = async (): Promise<void> => {
    clearTimer();
    try {
      const voice = await stopRecording();
      setClip(voice);
      setPhase('recorded');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'recording failed');
      setPhase('idle');
    }
  };

  const beginRecording = async (): Promise<void> => {
    setError(null);
    try {
      await startRecording();
      setPhase('recording');
      setElapsed(0);
      timer.current = setInterval(() => {
        setElapsed(prev => {
          const next = prev + 1;
          if (next >= MAX_VOICE_SECONDS) void finish();
          return next;
        });
      }, 1000);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'could not start recording');
      setPhase('idle');
    }
  };

  const send = async (): Promise<void> => {
    if (!clip) return;
    setPhase('sending');
    try {
      await onSend(clip);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'failed to send');
      setPhase('recorded');
    }
  };

  const fmt = (s: number): string => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={s.overlay} onPress={phase === 'recording' ? undefined : onClose}>
        <Pressable style={s.sheet} onPress={() => {}}>
          <Text style={s.title}>Voice message</Text>

          {error && <Text style={s.error}>{error}</Text>}

          {phase === 'recording' && (
            <View style={s.center}>
              <View style={s.recDot} />
              <Text style={s.timer}>{fmt(elapsed)}</Text>
              <Text style={s.hint}>Recording… (max {MAX_VOICE_SECONDS}s)</Text>
            </View>
          )}

          {phase === 'recorded' && clip && (
            <View style={s.previewBox}>
              <VoicePlayer voice={clip} />
            </View>
          )}

          {(phase === 'idle' || phase === 'sending') && phase !== 'sending' && (
            <Text style={s.hint}>Tap the mic to record a short voice note.</Text>
          )}

          <View style={s.actions}>
            {phase === 'idle' && (
              <Pressable style={s.micBtn} onPress={beginRecording}>
                <Icon name="🎙️" size={28}/>
              </Pressable>
            )}
            {phase === 'recording' && (
              <Pressable style={[s.micBtn, s.stopBtn]} onPress={finish}>
                <Text style={s.stopIcon}>■</Text>
              </Pressable>
            )}
            {phase === 'recorded' && (
              <View style={s.recordedActions}>
                <Pressable style={[s.btn, s.ghost]} onPress={beginRecording}>
                  <Text style={s.ghostText}>Re-record</Text>
                </Pressable>
                <Pressable style={s.btn} onPress={send}>
                  <Text style={s.btnText}>Send</Text>
                </Pressable>
              </View>
            )}
            {phase === 'sending' && <ActivityIndicator color={colors.accent} />}
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const s = StyleSheet.create({
  overlay: {flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'flex-end'},
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    padding: space.lg,
    paddingBottom: space.xxl,
  },
  title: {fontSize: typeScale.subheading, fontWeight: '700', color: colors.textPrimary, marginBottom: space.md},
  error: {color: colors.danger, fontSize: typeScale.caption, fontWeight: '400', marginBottom: space.sm},
  center: {alignItems: 'center', paddingVertical: space.lg, gap: space.xs},
  recDot: {width: 14, height: 14, borderRadius: 7, backgroundColor: colors.danger},
  timer: {fontSize: typeScale.heading, fontWeight: '700', color: colors.textPrimary},
  hint: {fontSize: typeScale.caption, fontWeight: '400', color: colors.textSecondary, textAlign: 'center', paddingVertical: space.sm},
  previewBox: {paddingVertical: space.sm},
  actions: {alignItems: 'center', marginTop: space.md},
  micBtn: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stopBtn: {backgroundColor: colors.danger},
  stopIcon: {color: '#fff', fontSize: 24, fontWeight: '700'},
  recordedActions: {flexDirection: 'row', gap: space.md},
  btn: {backgroundColor: colors.accent, borderRadius: radius.md, paddingHorizontal: space.xl, paddingVertical: space.md},
  btnText: {color: colors.bg, fontWeight: '700', fontSize: typeScale.body},
  ghost: {backgroundColor: colors.bg},
  ghostText: {color: colors.textSecondary, fontWeight: '600', fontSize: typeScale.body},
});
