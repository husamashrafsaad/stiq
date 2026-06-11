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
  return JSON.stringify(tree!.toJSON());
}

const emptyFeed = {items: [], log: []};
const noop = (): void => undefined;

describe('AppShell', () => {
  it('renders onboarding on a blank (unenrolled) app', () => {
    const text = render(
      <AppShell
        enrolled={false}
        lock="unlocked"
        connection="connected"
        feed={emptyFeed}
        inbox={[]}
        onSubmit={noop}
        onSendDm={noop}
      />,
    );
    expect(text).toContain('Join the community');
  });

  it('renders the lock screen when enrolled and locked', () => {
    const text = render(
      <AppShell
        enrolled
        lock="locked"
        connection="connected"
        feed={emptyFeed}
        inbox={[]}
        onSubmit={noop}
        onSendDm={noop}
      />,
    );
    expect(text).toContain('Locked');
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
    expect(text).toContain('Moderation Log');
  });
});
