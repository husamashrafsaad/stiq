/**
 * Root component — Step 1 scaffold.
 *
 * Renders an offline-gated shell. Until a Tor circuit is live (PLAN.md Steps 4–5),
 * the app shows a connection state and never attempts a clearnet connection.
 * The feed, tags, votes, comments, moderation, and DMs arrive in later steps.
 */
import React from 'react';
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

function App(): React.JSX.Element {
  const isDark = useColorScheme() === 'dark';

  // Hardcoded for the scaffold; driven by the Tor manager in Step 4.
  const connection: ConnectionState = 'disconnected';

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
