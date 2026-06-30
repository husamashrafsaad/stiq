/**
 * PinnedBar — the sticky "📌 PINNED" preview bar under a channel header. Tap to expand; an owner can
 * unpin from the expanded state.
 */
import React from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import {colors, ctType, ctTracking, ctRadius, ctSpace, ctWeight} from '../../tokens';

export function PinnedBar({
  text,
  expanded,
  onToggle,
  onUnpin,
}: {
  text: string;
  expanded: boolean;
  onToggle: () => void;
  /** Owner-only unpin (shown when expanded). Omit to hide. */
  onUnpin?: () => void;
}): React.JSX.Element {
  return (
    <View style={s.bar}>
      <Pressable style={s.headerRow} onPress={onToggle} hitSlop={6}>
        <Text style={s.label}>📌 PINNED</Text>
        <Text style={s.preview} numberOfLines={expanded ? 0 : 1}>{text}</Text>
        <Text style={s.chevron}>{expanded ? '▴' : '▾'}</Text>
      </Pressable>
      {expanded && onUnpin && (
        <Pressable onPress={onUnpin} hitSlop={6}>
          <Text style={s.unpin}>Unpin</Text>
        </Pressable>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  bar: {
    backgroundColor: colors.surfaceAlt,
    borderRadius: ctRadius.pinned,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: ctSpace.pinnedPadX,
    paddingVertical: ctSpace.pinnedPadY,
    marginHorizontal: ctSpace.side,
    marginTop: ctSpace.stackGap,
  },
  headerRow: {flexDirection: 'row', alignItems: 'center', gap: 8},
  label: {
    fontSize: ctType.microLabel.fontSize,
    fontWeight: ctWeight.bold,
    color: colors.accent,
    letterSpacing: ctTracking.pinned,
  },
  preview: {flex: 1, fontSize: ctType.refSnippet.fontSize + 1, color: colors.textSecondary},
  chevron: {fontSize: ctType.chipCount.fontSize, color: colors.textMuted},
  unpin: {fontSize: ctType.chipCount.fontSize, color: colors.danger, marginTop: 6, fontWeight: ctWeight.semibold},
});
