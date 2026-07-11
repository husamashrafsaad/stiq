/**
 * Reading view (NEWSSTAND_ARCHITECTURE.md §6). BUNDLE-ONLY: the reading view is ALWAYS the native
 * hermetic viewer — there is no client-side text renderer. The per-publication theme lives inside
 * the issuer's bundle. Exit is native pull-down-from-top only (StiqIssueView emits onClose).
 *
 * Reached only when the bundle is ready (hold-to-open is gated), but we defensively handle the
 * not-ready case with a "preparing" overlay rather than ever rendering an empty viewer or fetching.
 */
import React from 'react';
import {ActivityIndicator, Pressable, StyleSheet, Text, View} from 'react-native';
import {StiqIssueView} from './StiqIssueView';
import {T, FONT} from './tokens';
import type {BundleProgress} from '../types';

export interface ReadingViewProps {
  issueId: string;
  entry?: string;
  ready: boolean;
  progress?: BundleProgress;
  /** Native pull-down exit, renderer error, or back-from-preparing. */
  onExit: () => void;
}

export function ReadingView({issueId, entry, ready, progress, onExit}: ReadingViewProps): React.JSX.Element {
  if (!ready) {
    const pct = progress?.fraction != null ? Math.round(progress.fraction * 100) : undefined;
    const label =
      progress?.state === 'error'
        ? 'Could not prepare this letter.'
        : progress?.state === 'verifying'
          ? 'Verifying…'
          : 'Preparing…';
    return (
      <View style={styles.prep}>
        <ActivityIndicator color={T.accent} />
        <Text style={styles.prepText}>{label}</Text>
        {pct != null && progress?.state !== 'error' && <Text style={styles.prepPct}>{pct}%</Text>}
        <Pressable onPress={onExit} hitSlop={12} style={styles.back}>
          <Text style={styles.backText}>‹ back</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={styles.fill}>
      <StiqIssueView issueId={issueId} entry={entry} onClose={onExit} onError={onExit} style={styles.fill} />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: {flex: 1, backgroundColor: T.bg},
  prep: {flex: 1, backgroundColor: T.bg, alignItems: 'center', justifyContent: 'center', gap: 10},
  prepText: {color: T.text, fontSize: 15},
  prepPct: {color: T.textDim, fontFamily: FONT.mono, fontSize: 12},
  back: {position: 'absolute', top: 44, left: 16, padding: 8},
  backText: {color: T.textDim, fontSize: 15},
});
