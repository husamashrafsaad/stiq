/**
 * SwipeToReply — wrap a message row to make it swipe-to-reply, Telegram-style.
 *
 * Dragging the row to the RIGHT past a small threshold reveals a ↩ glyph in the left gutter and,
 * on release, fires `onReply()`. The row springs back either way. Built on the RN `PanResponder`
 * (no gesture-handler dependency): it only claims the gesture once movement is clearly horizontal,
 * so the surrounding vertical scroll keeps working.
 */
import React, {useRef} from 'react';
import {Animated, PanResponder, StyleSheet, Text, View} from 'react-native';
import {colors} from '../../tokens';

const TRIGGER = 56; // px of pull that commits the reply
const MAX_PULL = 80; // px the row can travel

export function SwipeToReply({
  onReply,
  enabled = true,
  children,
}: {
  onReply: () => void;
  enabled?: boolean;
  children: React.ReactNode;
}): React.JSX.Element {
  const translateX = useRef(new Animated.Value(0)).current;
  // Tracks whether the current drag has passed the trigger, so release knows to fire.
  const armed = useRef(false);

  const responder = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_e, g) =>
        enabled && g.dx > 6 && g.dx > Math.abs(g.dy) * 1.4,
      onPanResponderMove: (_e, g) => {
        const dx = Math.max(0, Math.min(g.dx, MAX_PULL));
        translateX.setValue(dx);
        armed.current = dx >= TRIGGER;
      },
      onPanResponderRelease: () => {
        const fire = armed.current;
        armed.current = false;
        Animated.spring(translateX, {toValue: 0, useNativeDriver: true, bounciness: 0, speed: 18}).start();
        if (fire) onReply();
      },
      onPanResponderTerminate: () => {
        armed.current = false;
        Animated.spring(translateX, {toValue: 0, useNativeDriver: true, bounciness: 0, speed: 18}).start();
      },
    }),
  ).current;

  if (!enabled) return <>{children}</>;

  // ↩ glyph fades/scales in as the row is pulled; it sits in the left gutter, behind the row.
  const iconOpacity = translateX.interpolate({inputRange: [0, TRIGGER], outputRange: [0, 1], extrapolate: 'clamp'});
  const iconScale = translateX.interpolate({inputRange: [0, TRIGGER], outputRange: [0.6, 1], extrapolate: 'clamp'});

  return (
    <View>
      <Animated.View style={[s.gutter, {opacity: iconOpacity, transform: [{scale: iconScale}]}]} pointerEvents="none">
        <View style={s.iconCircle}><Text style={s.icon}>↩</Text></View>
      </Animated.View>
      <Animated.View style={{transform: [{translateX}]}} {...responder.panHandlers}>
        {children}
      </Animated.View>
    </View>
  );
}

const s = StyleSheet.create({
  gutter: {position: 'absolute', left: 14, top: 0, bottom: 0, justifyContent: 'center'},
  iconCircle: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  icon: {color: colors.accent, fontSize: 16, lineHeight: 18},
});
