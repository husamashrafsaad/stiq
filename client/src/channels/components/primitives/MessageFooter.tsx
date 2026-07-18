/**
 * MessageFooter — the row under a post card's body. Per the handoff: the reaction chips + the
 * `💬 {replies}` button sit on the LEFT (all on ONE horizontal plane with the meta); the timestamp +
 * `⋯ More` sit on the RIGHT. The metrics (12px top margin, sizes) live here so every card footer is
 * identical. Reactions ride in via `leading` so a card shows reactions/replies/time/⋯ on one line.
 */
import React from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import {colors, ctType, ctSpace, DENSE_MAX_FONT_SCALE} from '../../tokens';

export function MessageFooter({
  time,
  /** Comment affordance ("💬 9" / "💬 reply"). Shown on the left only when replies are enabled. */
  comment,
  /** Leading node on the LEFT, before the comment counter — e.g. the inline reaction chips. */
  leading,
  /** Extra trailing node, e.g. <SendProgress/>, placed left of the ⋯. */
  trailing,
  /** ⋯ overflow menu (right). */
  onMenu,
}: {
  time: string;
  comment?: {label: string; onPress: () => void};
  leading?: React.ReactNode;
  trailing?: React.ReactNode;
  onMenu?: () => void;
}): React.JSX.Element {
  return (
    <View style={s.row}>
      <View style={s.left}>
        {leading}
        {comment && (
          <Pressable onPress={comment.onPress} hitSlop={8}>
            <Text style={s.comment} maxFontSizeMultiplier={DENSE_MAX_FONT_SCALE}>{comment.label}</Text>
          </Pressable>
        )}
      </View>
      <View style={s.right}>
        {trailing}
        <Text style={s.time} maxFontSizeMultiplier={DENSE_MAX_FONT_SCALE}>{time}</Text>
        {onMenu && (
          <Pressable hitSlop={8} onPress={onMenu} accessibilityLabel="message actions">
            <Text style={s.menuDots} maxFontSizeMultiplier={DENSE_MAX_FONT_SCALE}>⋯</Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: ctSpace.footerTop,
  },
  left: {flexDirection: 'row', alignItems: 'center', gap: ctSpace.chipGap, flexShrink: 1},
  right: {flexDirection: 'row', alignItems: 'center', gap: ctSpace.footerGap},
  time: {fontSize: 11.5, color: colors.textMuted},
  comment: {fontSize: ctType.chipCount.fontSize, color: colors.textSecondary},
  menuDots: {fontSize: 18, color: colors.textMuted},
});
