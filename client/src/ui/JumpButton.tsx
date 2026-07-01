/**
 * JumpButton — floating circular button, horizontally CENTERED at the bottom, that jumps a list to
 * its edge. Used as "scroll to top" in the feed and "scroll to latest" in channels/DMs (newest at
 * the bottom), so the chevron direction is configurable.
 */
import React from 'react';
import {Pressable, StyleSheet, Text} from 'react-native';
import {colors, radius} from './theme';

const BTN_SIZE = 42;

export interface JumpButtonProps {
  visible: boolean;
  direction: 'up' | 'down';
  onPress: () => void;
}

export function JumpButton({visible, direction, onPress}: JumpButtonProps): React.JSX.Element | null {
  if (!visible) return null;
  return (
    <Pressable style={s.btn} onPress={onPress} hitSlop={8} accessibilityLabel={direction === 'up' ? 'scroll to top' : 'scroll to latest'}>
      <Text style={[s.chevron, direction === 'up' ? s.up : s.down]}>⌄</Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  btn: {
    position: 'absolute',
    // Centre the FAB horizontally: anchor its left edge at 50% then pull back half its width.
    left: '50%',
    marginLeft: -BTN_SIZE / 2,
    bottom: 30,
    width: BTN_SIZE,
    height: BTN_SIZE,
    borderRadius: radius.pill,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOpacity: 0.45,
    shadowRadius: 22,
    shadowOffset: {width: 0, height: 8},
    elevation: 12,
  },
  // A clean chevron caret (▾) rotated per direction, rather than the thin arrow glyph.
  chevron: {
    color: colors.onAccent,
    fontSize: 18,
    lineHeight: 18,
    fontWeight: '800',
    textAlign: 'center',
    includeFontPadding: false,
  },
  up: {transform: [{rotate: '180deg'}], marginTop: -1},
  down: {marginTop: 1},
});
