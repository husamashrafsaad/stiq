/**
 * PendingApprovalScreen — shown after enrollment while the binding event has not yet
 * been sent to the relay (PLAN.md §3.3 / pendingBind.ts).
 *
 * The user is fully enrolled (key + credential on-device) but the relay doesn't know
 * about them yet. They choose when to connect. Their unpredictable timing — not a
 * mechanical timer — is what breaks any correlation between the organizer's blind-sign
 * and the moment a new npub appears on the relay.
 */
import React, {useState} from 'react';
import {
  ActivityIndicator,
  SafeAreaView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';

interface Props {
  onConnect: () => Promise<void>;
}

export function PendingApprovalScreen({onConnect}: Props): React.JSX.Element {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleConnect() {
    setError(null);
    setLoading(true);
    try {
      await onConnect();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Connection failed. Try again.');
      setLoading(false);
    }
  }

  return (
    <SafeAreaView style={styles.root}>
      <View style={styles.center}>
        <View style={styles.iconBox}>
          <Text style={styles.icon}>[~]</Text>
        </View>

        <Text style={styles.title}>You're in</Text>

        <Text style={styles.body}>
          Your identity and credential are saved on this device. The relay doesn't know
          about you yet — connect whenever you're ready.
        </Text>

        <Text style={styles.body}>
          Waiting before connecting helps protect your privacy: the longer the gap between
          your approval and your first connection, the harder it is for anyone to link the
          two events.
        </Text>

        {error && (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>{error}</Text>
          </View>
        )}

        <TouchableOpacity
          style={[styles.button, loading && styles.buttonDisabled]}
          onPress={handleConnect}
          disabled={loading}>
          {loading ? (
            <ActivityIndicator color="#000" />
          ) : (
            <Text style={styles.buttonText}>Connect to community</Text>
          )}
        </TouchableOpacity>

        <Text style={styles.hint}>
          You can close the app and come back later — this screen will be here.
        </Text>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: '#0b0b0b'},
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 28,
    gap: 16,
  },
  iconBox: {
    width: 64,
    height: 64,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#2a2a2a',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  icon: {fontSize: 22, color: '#e8f54e', fontFamily: 'monospace'},
  title: {fontSize: 22, fontWeight: '700', color: '#f2f2f2'},
  body: {fontSize: 14, color: '#888', textAlign: 'center', lineHeight: 22},
  hint: {fontSize: 12, color: '#444', textAlign: 'center'},
  errorBox: {
    backgroundColor: '#1a0808',
    borderWidth: 1,
    borderColor: '#3a1a1a',
    borderRadius: 8,
    padding: 10,
    alignSelf: 'stretch',
  },
  errorText: {color: '#ff5c5c', fontSize: 13, textAlign: 'center'},
  button: {
    backgroundColor: '#e8f54e',
    borderRadius: 12,
    paddingVertical: 14,
    paddingHorizontal: 32,
    alignItems: 'center',
    alignSelf: 'stretch',
  },
  buttonDisabled: {opacity: 0.4},
  buttonText: {color: '#000', fontWeight: '700', fontSize: 15},
});
