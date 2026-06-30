/**
 * ConnectionOverlay — the transient "connecting to Tor" gate.
 *
 * Shown while a user-visible connect is in flight (app launch, or after the user changes the
 * connection mode / hits Retry) and AUTO-DISMISSES the moment Tor is connected — the parent clears
 * `show` on the 'connected' transition. On failure it stays put with Retry / Connection-settings
 * actions instead of silently dropping the user onto a gated feed.
 *
 * Mounted at AppShell level (a sibling of the screen switch) so it also covers onboarding and the
 * launch sequence, and survives the user closing the Settings sheet mid-reconnect. It renders
 * nothing (`null`) when not showing, so it never disturbs a normal session — the existing offline
 * banner in MainScreen covers passive mid-session drops.
 */
import React from 'react';
import {ActivityIndicator, Modal, Pressable, StyleSheet, Text, View} from 'react-native';
import {colors, radius, space, type, weight} from '../../ui/theme';
import {describeConnection, type ConnectionState} from '../../connection';
import type {TorProgress, TransportType} from '../../tor/types';

const TRANSPORT_LABEL: Record<TransportType, string> = {
  direct: 'Direct Tor',
  webtunnel: 'WebTunnel',
  obfs4: 'obfs4 bridge',
  snowflake: 'Snowflake',
};

export interface ConnectionOverlayProps {
  connection: ConnectionState;
  /** Live bootstrap progress (percent + transport), or null before the first event. */
  progress: TorProgress | null;
  /** True while a user-visible connect is expected (launch / after Apply / after Retry). */
  show: boolean;
  /** Re-run the connect cascade with the current prefs. */
  onRetry: () => void;
  /** Open Settings → Connection so the user can pick a different mode. */
  onOpenConnectionSettings: () => void;
}

export function ConnectionOverlay({
  connection,
  progress,
  show,
  onRetry,
  onOpenConnectionSettings,
}: ConnectionOverlayProps): React.JSX.Element | null {
  // Nothing to show during a normal session, or the instant we connect (parent also clears `show`).
  if (!show || connection === 'connected') {
    return null;
  }
  const failed = connection === 'offline';

  return (
    <Modal visible transparent animationType="fade" onRequestClose={() => undefined}>
      <View style={s.overlay}>
        <View style={s.card}>
          {failed ? (
            <>
              <Text style={s.failTitle}>● Couldn’t connect to Tor</Text>
              <Text style={s.body}>
                Stiq couldn’t build a Tor circuit on this network. Try again, or switch to a
                connection mode built for restricted networks.
              </Text>
              <Pressable
                style={s.primaryBtn}
                onPress={onRetry}
                android_ripple={{color: '#ffffff20'}}>
                <Text style={s.primaryBtnText}>Retry</Text>
              </Pressable>
              <Pressable
                style={s.secondaryBtn}
                onPress={onOpenConnectionSettings}
                android_ripple={{color: '#ffffff10'}}>
                <Text style={s.secondaryBtnText}>Connection settings</Text>
              </Pressable>
            </>
          ) : (
            <>
              <ActivityIndicator color={colors.accent} size="large" />
              <Text style={s.title}>
                {connection === 'disconnected' ? 'Starting Tor…' : describeConnection(connection)}
              </Text>
              {progress && (
                <>
                  <Text style={s.transportLine}>
                    Trying {TRANSPORT_LABEL[progress.transport]}
                    {progress.summary ? ` · ${progress.summary}` : ''}
                  </Text>
                  <View style={s.progressTrack}>
                    <View
                      style={[
                        s.progressFill,
                        {width: `${Math.max(0, Math.min(100, progress.percent))}%`},
                      ]}
                    />
                  </View>
                  <Text style={s.progressPct}>{Math.round(progress.percent)}%</Text>
                </>
              )}
            </>
          )}
        </View>
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.6)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: space.xl,
  },
  card: {
    width: '86%',
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radius.lg,
    padding: space.xl,
    alignItems: 'center',
    gap: space.md,
  },
  title: {
    fontSize: type.subheading,
    fontWeight: weight.bold,
    color: colors.textPrimary,
    textAlign: 'center',
  },
  transportLine: {fontSize: type.caption, color: colors.textSecondary, textAlign: 'center'},
  progressTrack: {
    width: '100%',
    height: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceAlt,
    overflow: 'hidden',
  },
  progressFill: {height: 6, borderRadius: radius.pill, backgroundColor: colors.accent},
  progressPct: {fontSize: type.caption, color: colors.textMuted},
  failTitle: {
    fontSize: type.subheading,
    fontWeight: weight.bold,
    color: colors.danger,
    textAlign: 'center',
  },
  body: {
    fontSize: type.label,
    lineHeight: 21,
    color: colors.textSecondary,
    textAlign: 'center',
  },
  primaryBtn: {
    alignSelf: 'stretch',
    borderRadius: radius.md,
    paddingVertical: 14,
    alignItems: 'center',
    backgroundColor: colors.accent,
  },
  primaryBtnText: {fontSize: type.label, fontWeight: weight.semibold, color: colors.onAccent},
  secondaryBtn: {
    alignSelf: 'stretch',
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingVertical: 12,
    alignItems: 'center',
  },
  secondaryBtnText: {fontSize: type.label, fontWeight: weight.semibold, color: colors.accent},
});
