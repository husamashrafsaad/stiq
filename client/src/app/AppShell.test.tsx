import 'react-native';
import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {AppShell} from './AppShell';
import {toFeedItem} from '../feed/feed';
import {buildPost} from '../feed/compose';
import type {Event} from 'nostr-tools/pure';

function render(ui: React.ReactElement): string {
  let tree: renderer.ReactTestRenderer | undefined;
  // eslint-disable-next-line @typescript-eslint/no-floating-promises
  act(() => {
    tree = renderer.create(ui);
  });
  return JSON.stringify(
    tree!.toJSON(),
    (seen => (_k: string, v: unknown) => {
      if (v && typeof v === 'object') {
        if (seen.has(v)) return undefined;
        seen.add(v);
      }
      return v;
    })(new WeakSet<object>()),
  );
}

const emptyFeed = {items: [], log: []};
const noop = (): void => undefined;

const baseProps = {
  channels: [] as import('../channels/channels').Channel[],
  currentUserPubkey: null,
  isModerator: false,
  sendStatus: new Map<string, import('../nostr/outbox').SendStatus>(),
  onVote: noop,
  onCreateChannel: noop,
  onPostToChannel: noop,
  onGetThread: () => [] as import('../feed/thread').CommentNode[],
  onGetChannelMessages: () => [] as import('nostr-tools/pure').Event[],
};

describe('AppShell', () => {
  it('renders onboarding on a blank (unenrolled) app', () => {
    const text = render(
      <AppShell
        {...baseProps}
        enrolled={false}
        lock="unlocked"
        connection="connected"
        feed={emptyFeed}
        inbox={[]}
        onSubmit={noop}
        onSendDm={noop}
      />,
    );
    expect(text).toContain('I have a request code');
  });

  it('renders the lock screen when enrolled and locked', () => {
    const text = render(
      <AppShell
        {...baseProps}
        enrolled
        lock="locked"
        connection="connected"
        feed={emptyFeed}
        inbox={[]}
        onSubmit={noop}
        onSendDm={noop}
      />,
    );
    // LockScreen now renders the shared PinKeypad (stiq-onboarding-pin-lock-unification) — same
    // component/copy as OnboardingScreen's PIN step, not the old standalone PinPad's "Enter PIN".
    expect(text).toContain('Enter your PIN');
  });

  it('renders the feed (with the post) when enrolled and unlocked', () => {
    const item = toFeedItem({
      ...buildPost('hello feed', ['news']),
      id: 'p1',
      pubkey: 'a'.repeat(64),
      sig: 's',
    } as Event);

    const text = render(
      <AppShell
        {...baseProps}
        enrolled
        lock="unlocked"
        connection="connected"
        feed={{items: [item], log: []}}
        inbox={[]}
        onSubmit={noop}
        onSendDm={noop}
      />,
    );
    expect(text).toContain('hello feed');
    expect(text).toContain('Log');
  });
});
