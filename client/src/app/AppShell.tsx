/**
 * AppShell — the composition root that renders the right screen for the current app state
 * (PLAN.md §3.3, §3.5). Keeps screen selection in one place; the screens themselves are
 * dumb. State (enrollment, lock, connection, feed) is supplied by App.tsx.
 */
import React from 'react';
import type {Event} from 'nostr-tools/pure';
import type {ConnectionState} from '../connection';
import type {LockState} from '../lock/autolock';
import type {Feed} from '../feed/feed';
import type {VoteDirection} from '../feed/voting';
import type {CommentNode} from '../feed/thread';
import type {Conversation} from '../dm/conversations';
import type {Channel, ChannelMetadata} from '../channels/channels';
import type {UnlockOutcome} from '../lock/controller';
import {resolveScreen} from './route';
import {OnboardingScreen} from './screens/OnboardingScreen';
import {LockScreen} from './screens/LockScreen';
import {MainScreen} from './screens/MainScreen';
import type {Session} from '../onboarding/enrollment';

export interface AppShellProps {
  enrolled: boolean;
  lock: LockState;
  connection: ConnectionState;
  feed: Feed;
  inbox: Conversation[];
  channels: Channel[];
  /** Set when the organizer response QR was scanned via deep link (stiq://cred-resp). */
  incomingResponseCode?: string | null;
  onResponseCodeConsumed?: () => void;
  onEnroll?: (session: Session, pin: string, duressPin: string) => Promise<void>;
  /** Verifies a PIN on the lock screen (standard unlock vs duress wipe). */
  onSubmitPin?: (pin: string) => Promise<UnlockOutcome>;
  /** Called on any user interaction; resets the auto-lock inactivity timer. */
  onUserActivity?: () => void;
  onSubmit: (content: string, tags: string[]) => void;
  onSendDm: (peer: string, text: string) => void;
  onVote: (postId: string, authorPubkey: string, direction: VoteDirection) => void;
  onCreateChannel: (meta: ChannelMetadata) => void;
  onPostToChannel: (channelId: string, content: string) => void;
  onGetThread: (postId: string) => CommentNode[];
  onGetChannelMessages: (channelId: string) => Event[];
}

export function AppShell(props: AppShellProps): React.JSX.Element {
  const screen = resolveScreen({enrolled: props.enrolled, lock: props.lock});
  switch (screen) {
    case 'onboarding':
      return (
        <OnboardingScreen
          connection={props.connection}
          onEnroll={props.onEnroll}
          incomingResponseCode={props.incomingResponseCode}
          onResponseCodeConsumed={props.onResponseCodeConsumed}
        />
      );
    case 'lock':
      return <LockScreen onSubmitPin={props.onSubmitPin} />;
    case 'feed':
      return (
        <MainScreen
          feed={props.feed}
          inbox={props.inbox}
          channels={props.channels}
          connection={props.connection}
          onUserActivity={props.onUserActivity}
          onSubmit={props.onSubmit}
          onSendDm={props.onSendDm}
          onVote={props.onVote}
          onCreateChannel={props.onCreateChannel}
          onPostToChannel={props.onPostToChannel}
          onGetThread={props.onGetThread}
          onGetChannelMessages={props.onGetChannelMessages}
        />
      );
  }
}
