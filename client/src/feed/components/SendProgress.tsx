/**
 * SendProgress — delivery indicator for an optimistic write, shown as a small circular ring
 * that fills as the event progresses:
 *   sending  → ~2/5  (in flight to the relay over Tor)
 *   accepted → ~4/5  (relay returned OK)
 *   confirmed→  5/5  (echoed back to this device — fully delivered; then it disappears)
 *   failed   →  red, with Retry + Cancel
 *
 * No SVG dependency: the ring is a rounded, clipped circle with a bottom-anchored fill that
 * rises with progress.
 */
import React from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import {colors, type as typeScale, weight} from '../../ui/theme';
import type {SendStatus} from '../../nostr/outbox';

const FILL: Record<Exclude<SendStatus, 'failed'>, number> = {
  sending: 0.4,
  accepted: 0.8,
  confirmed: 1,
};

export interface SendProgressProps {
  status?: SendStatus;
  onRetry?: () => void;
  onCancel?: () => void;
  /** Compact variant (e.g. inline in a channel message). */
  size?: number;
}

export function SendProgress({status, onRetry, onCancel, size = 16}: SendProgressProps): React.JSX.Element | null {
  if (!status) return null;

  if (status === 'failed') {
    return (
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
    );
  }

  const fill = FILL[status];
  const ring = (
    <View style={[s.ring, {width: size, height: size, borderRadius: size / 2}]}>
      <View style={[s.fill, {height: `${fill * 100}%`}]} />
    </View>
  );

  // While in flight (not yet confirmed) the user can cancel the send.
  if (status !== 'confirmed' && onCancel) {
    return (
      <Pressable style={s.row} onPress={onCancel} hitSlop={6} accessibilityLabel="cancel sending">
        {ring}
        <Text style={s.cancelInline}>✕</Text>
      </Pressable>
    );
  }
  return ring;
}

const s = StyleSheet.create({
  row: {flexDirection: 'row', alignItems: 'center', gap: 4},
  ring: {
    borderWidth: 1.5,
    borderColor: colors.accent,
    backgroundColor: 'transparent',
    overflow: 'hidden',
    justifyContent: 'flex-end',
  },
  fill: {width: '100%', backgroundColor: colors.accent},
  cancelInline: {color: colors.textMuted, fontSize: typeScale.caption},
  failedRow: {flexDirection: 'row', alignItems: 'center', gap: 8},
  failedText: {fontSize: typeScale.micro + 1, color: colors.danger, fontWeight: weight.semibold},
  retry: {fontSize: typeScale.micro + 1, color: colors.accent, fontWeight: weight.semibold},
  cancel: {fontSize: typeScale.micro + 1, color: colors.textMuted, fontWeight: weight.semibold},
});
