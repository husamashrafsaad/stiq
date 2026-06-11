/**
 * OnboardingScreen — shown on a blank app (PLAN.md §3.3). The two-way blind-credential
 * scan flow (community QR → request QR → response QR) plugs in here; this is the entry
 * placeholder pending the native camera/QR components.
 */
import React from 'react';
import {SafeAreaView, StyleSheet, Text, View} from 'react-native';

export function OnboardingScreen(): React.JSX.Element {
  return (
    <SafeAreaView style={styles.root}>
      <View style={styles.center}>
        <Text style={styles.title}>Join the community</Text>
        <Text style={styles.body}>
          Scan the invite from an organizer. Your identity is created privately on this
          device — no one else can see it.
        </Text>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: '#0b0b0b'},
  center: {flex: 1, alignItems: 'center', justifyContent: 'center', padding: 28},
  title: {fontSize: 24, fontWeight: '700', color: '#f2f2f2', marginBottom: 12},
  body: {fontSize: 15, color: '#bbbbbb', textAlign: 'center', lineHeight: 22},
});
