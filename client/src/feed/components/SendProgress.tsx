/**
 * SendProgress — delivery indicator for an optimistic write.
 *
 * Two visible states, by design:
 *   in flight (sending / accepted) → a thin indeterminate progress bar
 *   confirmed                      → a brief ✓ that fades out (post is simply there afterwards)
 *   failed / rejected              → red "failed" with Retry and Cancel (Cancel = stop retrying).
 *                                    'rejected' (the relay returned an OK frame saying no) also shows
 *                                    the relay's reason as muted subtext so the failure isn't opaque.
 *
 * There is intentionally no cancel control while a send is in flight; cancelling is only offered
 * after a failure. No SVG dependency — the bar is a clipped track with a sliding segment.
 */
import React, {useEffect, useRef} from 'react';
import {Animated, Easing, Pressable, StyleSheet, Text, View} from 'react-native';
import {colors, type as typeScale, weight} from '../../ui/theme';
import type {SendStatus} from '../../nostr/outbox';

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

  // 'rejected' (a genuine relay OK-frame refusal) is shown like 'failed', plus the relay's reason so
  // the failure isn't opaque. It is NOT auto-retried (see outbox.unsent), but manual Retry stays.
  if (status === 'failed' || status === 'rejected') {
    return (
      <View style={s.failedWrap}>
        <View style={s.failedRow}>
          <Text style={s.failedText}>failed</Text>
          {onRetry && (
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
        {reason ? (
          <Text style={s.reason} numberOfLines={2}>{reason}</Text>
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
  retry: {fontSize: typeScale.micro + 1, color: colors.accent, fontWeight: weight.semibold},
  cancel: {fontSize: typeScale.micro + 1, color: colors.textMuted, fontWeight: weight.semibold},
});
