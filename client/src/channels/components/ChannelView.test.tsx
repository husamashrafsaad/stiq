import 'react-native';
import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {ChannelView} from './ChannelView';
import type {Event} from 'nostr-tools/pure';

const channel = {id: 'c1', owner: 'a'.repeat(64), name: 'Dispatch', about: 'updates'};
const messages: Event[] = [
  {id: 'm1', pubkey: 'a'.repeat(64), created_at: 1, kind: 42, tags: [], content: 'first broadcast', sig: 's'},
];

it('renders channel header, messages, and the owner composer', () => {
  const sent: string[] = [];
  let tree: renderer.ReactTestRenderer | undefined;
  act(() => {
    tree = renderer.create(
      <ChannelView channel={channel} messages={messages} isOwner onBroadcast={t => sent.push(t)} />,
    );
  });

  const text = JSON.stringify(tree!.toJSON());
  expect(text).toContain('Dispatch');
  expect(text).toContain('first broadcast');

  const broadcast = tree!.root.findAll(n => n.props.accessibilityLabel === 'broadcast')[0]!;
  expect(broadcast).toBeDefined(); // owner sees the composer
});
