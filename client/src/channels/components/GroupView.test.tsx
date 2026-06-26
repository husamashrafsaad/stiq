// theme.ts pulls in async-storage, which has no Jest mock in this repo; stub it.
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

import 'react-native';
import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {GroupView} from './GroupView';
import type {Event} from 'nostr-tools/pure';

const ME = 'a'.repeat(64);
const BOB = 'b'.repeat(64);
const messages: Event[] = [
  {id: 'm1', pubkey: BOB, created_at: 1, kind: 9, tags: [['h', 'g1']], content: 'hi group', sig: 's'},
];

function base() {
  return {
    groupId: 'g1',
    name: 'Builders',
    about: 'a managed group',
    members: [ME, BOB],
    admins: [ME],
    messages,
    currentUserPubkey: ME,
    isMember: true,
    isAdmin: true,
    onJoin: jest.fn(),
    onLeave: jest.fn(),
    onKick: jest.fn(),
    onPostChat: jest.fn(),
    onBack: jest.fn(),
  };
}

function render(props: ReturnType<typeof base>): renderer.ReactTestRenderer {
  let tree: renderer.ReactTestRenderer | undefined;
  act(() => {
    tree = renderer.create(<GroupView {...props} />);
  });
  return tree!;
}

/** All string children rendered anywhere in the tree, concatenated. */
function allText(tree: renderer.ReactTestRenderer): string {
  return tree.root
    .findAll(() => true)
    .flatMap(n => (Array.isArray(n.children) ? n.children : []))
    .filter((c): c is string => typeof c === 'string')
    .join(' ');
}

it('renders group name, chat, and a member-count header', () => {
  const text = allText(render(base()));
  expect(text).toContain('Builders');
  expect(text).toContain('hi group');
  expect(text).toContain('member'); // "2 member(s)" header
});

it('an admin sees Kick for other members but not for themselves', () => {
  const tree = render(base());
  act(() => {
    tree.root.findAll(n => n.props.accessibilityLabel === 'toggle-members')[0]!.props.onPress();
  });
  expect(tree.root.findAll(n => n.props.accessibilityLabel === `kick-${BOB}`).length).toBeGreaterThan(0);
  expect(tree.root.findAll(n => n.props.accessibilityLabel === `kick-${ME}`)).toHaveLength(0);
});

it('kicking a member invokes onKick with their pubkey', () => {
  const props = base();
  const tree = render(props);
  act(() => {
    tree.root.findAll(n => n.props.accessibilityLabel === 'toggle-members')[0]!.props.onPress();
  });
  act(() => {
    tree.root.findAll(n => n.props.accessibilityLabel === `kick-${BOB}`)[0]!.props.onPress();
  });
  expect(props.onKick).toHaveBeenCalledWith(BOB);
});

it('a non-admin member sees no Kick controls', () => {
  const props = {...base(), isAdmin: false, admins: []};
  const tree = render(props);
  act(() => {
    tree.root.findAll(n => n.props.accessibilityLabel === 'toggle-members')[0]!.props.onPress();
  });
  expect(tree.root.findAll(n => String(n.props.accessibilityLabel).startsWith('kick-'))).toHaveLength(0);
});

it('a non-member sees Join and no composer', () => {
  const props = {...base(), isMember: false, isAdmin: false, admins: []};
  const tree = render(props);
  expect(tree.root.findAll(n => n.props.accessibilityLabel === 'join-group').length).toBeGreaterThan(0);
  expect(tree.root.findAll(n => n.props.accessibilityLabel === 'group-composer')).toHaveLength(0);
});

it('a member can send chat via the composer', () => {
  const props = base();
  const tree = render(props);
  act(() => {
    tree.root.findAll(n => n.props.accessibilityLabel === 'group-composer')[0]!.props.onChangeText('hello');
  });
  act(() => {
    tree.root.findAll(n => n.props.accessibilityLabel === 'group-send')[0]!.props.onPress();
  });
  expect(props.onPostChat).toHaveBeenCalledWith('hello');
});
