/**
 * LockScreen — shown when an enrolled app is locked (PLAN.md §3.5). The PIN pad / biometric
 * prompt plug into onPin; the controller (lock/controller.ts) routes standard/duress.
 */
import React from 'react';
import {SafeAreaView, StyleSheet, Text, View} from 'react-native';

export function LockScreen(): React.JSX.Element {
  return (
    <SafeAreaView style={styles.root}>
      <View style={styles.center}>
        <Text style={styles.title}>Locked</Text>
        <Text style={styles.body}>Enter your PIN to continue.</Text>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: '#0b0b0b'},
  center: {flex: 1, alignItems: 'center', justifyContent: 'center', padding: 28},
  title: {fontSize: 22, fontWeight: '700', color: '#f2f2f2', marginBottom: 8},
  body: {fontSize: 14, color: '#bbbbbb'},
});
