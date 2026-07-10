// Re-mock with jest.fn so copy-link assertions can inspect the call (same pattern as
// PostCard.test.tsx / GroupView.test.tsx — the default moduleNameMapper stub's setString is a
// plain no-op function).
jest.mock('@react-native-clipboard/clipboard', () => ({setString: jest.fn(), getString: jest.fn()}), {virtual: true});

import 'react-native';
import React from 'react';
import renderer, {act} from 'react-test-renderer';
import * as nip19 from 'nostr-tools/nip19';
import Clipboard from '@react-native-clipboard/clipboard';
import {CommentItem} from './CommentItem';
import type {CommentNode} from '../thread';
import type {Event} from 'nostr-tools/pure';

const ID = 'e'.repeat(64);
const AUTHOR = 'a'.repeat(64);

function makeNode(): CommentNode {
  const event: Event = {id: ID, pubkey: AUTHOR, created_at: 1, kind: 1111, tags: [], content: 'hi', sig: 's'};
  return {event, depth: 0, children: []};
}

it('copies a nostr:note… link from the ⋯ menu (B12)', () => {
  let tree: renderer.ReactTestRenderer | undefined;
  act(() => {
    tree = renderer.create(
      <CommentItem node={makeNode()} collapsed={false} onToggle={() => {}} onReply={() => {}} />,
    );
  });
  act(() => {
    tree!.root.findAll(n => n.props.accessibilityLabel === 'comment-more')[0]!.props.onPress();
  });
  act(() => {
    // Walk up from the "Copy link" text to the nearest ancestor with a function onPress — that's
    // its row Pressable, not the sheet's own outer dismiss-on-backdrop Pressables further up.
    let node: renderer.ReactTestInstance | null = tree!.root.findAll(n => n.props.children === 'Copy link')[0]!;
    while (node && typeof node.props.onPress !== 'function') node = node.parent;
    node!.props.onPress();
  });
  expect(Clipboard.setString).toHaveBeenCalledWith(`nostr:${nip19.noteEncode(ID)}`);
});
