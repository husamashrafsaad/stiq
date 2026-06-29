/**
 * FormatToolbar — Telegram-style formatting bar that appears above the keyboard when
 * text is selected in the composer. Sits outside the ScrollView so it always stays
 * pinned to the bottom of the visible area.
 */
import React from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import {colors, radius, space, type as typeScale} from '../../ui/theme';
import {fonts} from '../../ui/typography';

export interface FormatToolbarProps {
  onBold: () => void;
  onItalic: () => void;
  onUnderline: () => void;
  onHeading: () => void;
  onCode: () => void;
}

export function FormatToolbar({onBold, onItalic, onUnderline, onHeading, onCode}: FormatToolbarProps): React.JSX.Element {
  return (
    <View style={s.bar}>
      <FormatBtn label="B" bold onPress={onBold} />
      <FormatBtn label="I" italic onPress={onItalic} />
      <FormatBtn label="U" underline onPress={onUnderline} />
      <View style={s.sep} />
      <FormatBtn label="H2" onPress={onHeading} />
      <FormatBtn label="{ }" onPress={onCode} mono />
    </View>
  );
}

function FormatBtn({
  label,
  bold,
  italic,
  underline,
  mono,
  onPress,
}: {
  label: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  mono?: boolean;
  onPress: () => void;
}): React.JSX.Element {
  return (
    <Pressable style={s.btn} onPress={onPress} android_ripple={{color: '#ffffff20'}}>
      <Text
        style={[
          s.btnText,
          bold && {fontWeight: '700'},
          italic && {fontStyle: 'italic'},
          underline && {textDecorationLine: 'underline'},
          mono && {fontFamily: fonts.mono},
        ]}>
        {label}
      </Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surfaceHover,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    gap: 2,
  },
  btn: {
    paddingHorizontal: space.md,
    paddingVertical: 8,
    borderRadius: radius.sm,
    minWidth: 40,
    alignItems: 'center',
  },
  btnText: {
    fontSize: typeScale.label + 1,
    fontWeight: '400',
    color: colors.textPrimary,
  },
  sep: {
    width: 1,
    height: 20,
    backgroundColor: colors.border,
    marginHorizontal: space.xs,
  },
});
