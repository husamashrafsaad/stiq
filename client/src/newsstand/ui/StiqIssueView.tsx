/**
 * RN wrapper for the native hermetic viewer (NEWSSTAND_ARCHITECTURE.md §4).
 *
 * A thin binding around the native "StiqIssueView" component. It exposes only `issueId` + `entry`
 * (which stored+encrypted bundle to render) and the native events `onReady` / `onClose` (native
 * pull-down exit) / `onError`. Deliberately NO message/postMessage prop — issuer JS/WASM has no
 * channel to the app; the exit gesture is detected natively.
 */
import React from 'react';
import {requireNativeComponent, type NativeSyntheticEvent, type ViewStyle} from 'react-native';

interface NativeProps {
  issueId?: string;
  entry?: string;
  onReady?: (e: NativeSyntheticEvent<Record<string, never>>) => void;
  onClose?: (e: NativeSyntheticEvent<Record<string, never>>) => void;
  onError?: (e: NativeSyntheticEvent<Record<string, never>>) => void;
  style?: ViewStyle;
}

const NativeStiqIssueView = requireNativeComponent<NativeProps>('StiqIssueView');

export interface StiqIssueViewProps {
  /** The issue whose stored+verified bundle to render. */
  issueId: string;
  /** Entry document within the bundle zip. Defaults to index.html. */
  entry?: string;
  /** Fired when the native pull-down-from-top exit commits. */
  onClose: () => void;
  /** Fired once the bundle has rendered. */
  onReady?: () => void;
  /** Fired on decrypt/unzip/renderer failure (incl. renderer-process death → fail closed). */
  onError?: () => void;
  style?: ViewStyle;
}

export function StiqIssueView({issueId, entry, onClose, onReady, onError, style}: StiqIssueViewProps): React.JSX.Element {
  return (
    <NativeStiqIssueView
      issueId={issueId}
      entry={entry}
      onReady={onReady ? () => onReady() : undefined}
      onClose={() => onClose()}
      onError={onError ? () => onError() : undefined}
      style={style}
    />
  );
}
