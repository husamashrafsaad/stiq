/**
 * AppShell — the composition root that renders the right screen for the current app state
 * (PLAN.md §3.3, §3.5). Keeps screen selection in one place; the screens themselves are
 * dumb. State (enrollment, lock, connection, feed) is supplied by App.tsx.
 */
import React from 'react';
import type {ConnectionState} from '../connection';
import type {LockState} from '../lock/autolock';
import type {Feed} from '../feed/feed';
import type {Conversation} from '../dm/conversations';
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
  onEnroll?: (session: Session, pin: string, duressPin: string) => Promise<void>;
  onSubmit: (content: string, tags: string[]) => void;
  onSendDm: (peer: string, text: string) => void;
}

export function AppShell(props: AppShellProps): React.JSX.Element {
  const screen = resolveScreen({enrolled: props.enrolled, lock: props.lock});
  switch (screen) {
    case 'onboarding':
      return <OnboardingScreen connection={props.connection} onEnroll={props.onEnroll} />;
    case 'lock':
      return <LockScreen />;
    case 'feed':
      return (
        <MainScreen
          feed={props.feed}
          inbox={props.inbox}
          connection={props.connection}
          onSubmit={props.onSubmit}
          onSendDm={props.onSendDm}
        />
      );
  }
}
