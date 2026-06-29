/**
 * JumpButton — floating circular button in the bottom-right that jumps a list to its edge.
 * Used as "scroll to top" in the feed and "scroll to latest" in channels/DMs (newest at
 * the bottom), so the arrow direction is configurable.
 */
import React from 'react';
import {Pressable, StyleSheet, Text} from 'react-native';
import {colors, radius} from './theme';

export interface JumpButtonProps {
  visible: boolean;
  direction: 'up' | 'down';
  onPress: () => void;
}

export function JumpButton({visible, direction, onPress}: JumpButtonProps): React.JSX.Element | null {
  if (!visible) return null;
  return (
    <Pressable style={s.btn} onPress={onPress} hitSlop={8} accessibilityLabel={direction === 'up' ? 'scroll to top' : 'scroll to latest'}>
      <Text style={s.arrow}>{direction === 'up' ? '↑' : '↓'}</Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  btn: {
    position: 'absolute',
    right: 16,
    bottom: 30,
    width: 42,
    height: 42,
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
  arrow: {color: colors.onAccent, fontSize: 20},
});
