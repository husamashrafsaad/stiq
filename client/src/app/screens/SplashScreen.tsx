/**
 * SplashScreen — the neutral launch screen shown while the runtime determines the real app state.
 *
 * On cold start the snapshot defaults to `enrolled: false`; without this gate the app would render
 * the onboarding welcome for a frame before `AppRuntime.init()` reads the keystore and flips to the
 * lock screen. Showing this calm, on-brand splash until hydration removes that flash. It is just the
 * `Stiq.` wordmark on the app background — no spinner, no chrome.
 */
import React from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {colors, weight} from '../../ui/theme';
import {fonts} from '../../ui/typography';

export function SplashScreen(): React.JSX.Element {
  return (
    <View style={s.root}>
      <Text style={s.wordmark}>
        Stiq<Text style={s.dot}>.</Text>
      </Text>
    </View>
  );
}

const s = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg, alignItems: 'center', justifyContent: 'center'},
  wordmark: {fontFamily: fonts.serif, fontSize: 42, fontWeight: weight.bold, color: colors.textPrimary, letterSpacing: 0.4},
  dot: {color: colors.accent},
});
