/**
 * Root component.
 *
 * Renders an offline-gated shell driven by the Tor manager (PLAN.md §3.2). The app
 * bootstraps the bundled Tor daemon over a bridge on launch and reflects its state; it
 * never attempts a clearnet connection. When no native Tor module is present (e.g. before
 * the native build) it correctly settles on the offline state.
 * The feed, tags, votes, comments, moderation, and DMs arrive in later steps.
 */
import React, {useEffect, useState} from 'react';
import {
  SafeAreaView,
  StatusBar,
  StyleSheet,
  Text,
  useColorScheme,
  View,
} from 'react-native';
import {APP_NAME} from './src/config';
import {describeConnection, isOnline, type ConnectionState} from './src/connection';
import {createTorManager} from './src/tor';

function App(): React.JSX.Element {
  const isDark = useColorScheme() === 'dark';
  const [connection, setConnection] = useState<ConnectionState>('disconnected');

  useEffect(() => {
    const manager = createTorManager();
    const unsubscribe = manager.onChange(setConnection);
    void manager.connect();
    return () => {
      unsubscribe();
      void manager.disconnect();
    };
  }, []);

  return (
    <SafeAreaView style={[styles.root, isDark ? styles.dark : styles.light]}>
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} />
      <View style={styles.center}>
        <Text style={[styles.title, isDark && styles.titleDark]}>{APP_NAME}</Text>
        <Text style={[styles.status, isDark && styles.statusDark]}>
          {describeConnection(connection)}
        </Text>
        {!isOnline(connection) && (
          <Text style={[styles.hint, isDark && styles.statusDark]}>
            Waiting for a Tor circuit. No clearnet fallback.
          </Text>
        )}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1},
  light: {backgroundColor: '#ffffff'},
  dark: {backgroundColor: '#0b0b0b'},
  center: {flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24},
  title: {fontSize: 32, fontWeight: '700', color: '#111111'},
  titleDark: {color: '#f2f2f2'},
  status: {marginTop: 12, fontSize: 16, color: '#444444'},
  statusDark: {color: '#bbbbbb'},
  hint: {marginTop: 8, fontSize: 13, color: '#888888', textAlign: 'center'},
});

export default App;
