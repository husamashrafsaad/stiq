/**
 * SendProgress — delivery indicator for an optimistic write.
 *
 * Two visible states, by design:
 *   in flight (sending / accepted) → a thin indeterminate progress bar
 *   confirmed                      → a brief ✓ that fades out (post is simply there afterwards)
 *   failed (ambiguous/transient)   → red "failed" with Retry and Cancel (Cancel = stop retrying).
 *   rejected (permanent relay "no")→ red "failed" with Cancel ONLY — retrying the same signed event
 *                                    is futile (C3), so no Retry is offered. Both 'failed' and
 *                                    'rejected' show the relay's reason as muted subtext (when present)
 *                                    so the failure isn't opaque.
 *
 * There is intentionally no cancel control while a send is in flight; cancelling is only offered
 * after a failure. No SVG dependency — the bar is a clipped track with a sliding segment.
 */
import React, {useEffect, useRef} from 'react';
import {Animated, Easing, Pressable, StyleSheet, Text, View} from 'react-native';
import {colors, type as typeScale, weight} from '../../ui/theme';
import type {SendStatus} from '../../nostr/outbox';
import {calmRejection} from '../rejectionMessages';

export interface SendProgressProps {
  status?: SendStatus;
  /** Relay's rejection reason (when status is 'rejected'); shown as muted subtext under "failed". */
  reason?: string;
  onRetry?: () => void;
  /** Stop retrying / dismiss after a failure. */
  onCancel?: () => void;
  /** Nominal scale; the bar width derives from it (kept for call-site compatibility). */
  size?: number;
}

export function SendProgress({status, reason, onRetry, onCancel, size = 16}: SendProgressProps): React.JSX.Element | null {
  const trackWidth = Math.round(size * 2.6);
  const segWidth = Math.round(trackWidth * 0.4);
  const slide = useRef(new Animated.Value(0)).current;
  const fade = useRef(new Animated.Value(1)).current;

  const inFlight = status === 'sending' || status === 'accepted';
  const confirmed = status === 'confirmed';

  // Indeterminate sliding segment while the send is in flight.
  useEffect(() => {
    if (!inFlight) return;
    slide.setValue(0);
    const anim = Animated.loop(
      Animated.timing(slide, {
        toValue: 1,
        duration: 950,
        easing: Easing.inOut(Easing.ease),
        useNativeDriver: true,
      }),
    );
    anim.start();
    return () => anim.stop();
  }, [inFlight, slide]);

  // On success: hold the ✓ briefly, then fade it out.
  useEffect(() => {
    if (!confirmed) return;
    fade.setValue(1);
    const anim = Animated.timing(fade, {
      toValue: 0,
      duration: 450,
      delay: 900,
      easing: Easing.in(Easing.ease),
      useNativeDriver: true,
    });
    anim.start();
    return () => anim.stop();
  }, [confirmed, fade]);

  if (!status) return null;

  // 'failed' (ambiguous/transient) and 'rejected' (a permanent relay OK-frame refusal) both render as
  // red "failed" with the relay's reason so the failure isn't opaque. Retry is offered ONLY for
  // 'failed': a permanent 'rejected' is terminal (see outbox.unsent) and re-sending the SAME signed
  // event just earns the same "no" (C3), so it shows Cancel only.
  if (status === 'failed' || status === 'rejected') {
    const canRetry = status === 'failed';
    // Map the raw relay reason to calm, plain-language copy at RENDER time only (the raw message
    // stays in the outbox/logs). An unknown/legacy code falls back to the raw prose with no
    // next-step — byte-identical to what the user saw before T12.
    const calm = reason ? calmRejection(reason) : null;
    return (
      <View style={s.failedWrap}>
        <View style={s.failedRow}>
          <Text style={s.failedText}>failed</Text>
          {canRetry && onRetry && (
            <Pressable onPress={onRetry} hitSlop={8}>
              <Text style={s.retry}>Retry</Text>
            </Pressable>
          )}
          {onCancel && (
            <Pressable onPress={onCancel} hitSlop={8}>
              <Text style={s.cancel}>Cancel</Text>
            </Pressable>
          )}
        </View>
        {calm ? (
          <>
            <Text style={s.reason} numberOfLines={2}>{calm.text}</Text>
            {calm.nextStep ? (
              <Text style={s.nextStep} numberOfLines={1}>{calm.nextStep}</Text>
            ) : null}
          </>
        ) : null}
      </View>
    );
  }

  if (confirmed) {
    return <Animated.Text style={[s.check, {opacity: fade}]}>✓</Animated.Text>;
  }

  // In flight: thin indeterminate bar.
  const translateX = slide.interpolate({
    inputRange: [0, 1],
    outputRange: [-segWidth, trackWidth],
  });
  return (
    <View style={[s.track, {width: trackWidth}]} accessibilityLabel="sending">
      <Animated.View style={[s.segment, {width: segWidth, transform: [{translateX}]}]} />
    </View>
  );
}

const s = StyleSheet.create({
  track: {
    height: 3,
    borderRadius: 1.5,
    backgroundColor: colors.border,
    overflow: 'hidden',
    justifyContent: 'center',
  },
  segment: {height: 3, borderRadius: 1.5, backgroundColor: colors.accent},
  check: {color: colors.accent, fontSize: typeScale.caption, fontWeight: weight.semibold},
  failedWrap: {alignItems: 'flex-end', gap: 2},
  failedRow: {flexDirection: 'row', alignItems: 'center', gap: 8},
  failedText: {fontSize: typeScale.micro + 1, color: colors.danger, fontWeight: weight.semibold},
  reason: {fontSize: typeScale.micro, color: colors.textMuted, textAlign: 'right', maxWidth: 200},
  nextStep: {fontSize: typeScale.micro, color: colors.textMuted, textAlign: 'right', maxWidth: 200},
  retry: {fontSize: typeScale.micro + 1, color: colors.accent, fontWeight: weight.semibold},
  cancel: {fontSize: typeScale.micro + 1, color: colors.textMuted, fontWeight: weight.semibold},
});
