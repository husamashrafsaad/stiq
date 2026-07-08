// theme.ts pulls in async-storage, which has no Jest mock in this repo; stub it.
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
// RichText → LinkChip imports the clipboard native module, which has no Jest mock; stub it.
jest.mock('@react-native-clipboard/clipboard', () => ({setString: jest.fn(), getString: jest.fn()}), {virtual: true});
// LinkChip → SafeWebView imports react-native-webview (ESM, untransformed in tests); stub it.
jest.mock('react-native-webview', () => ({WebView: () => null}), {virtual: true});

import 'react-native';
import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {GroupView} from './GroupView';
import * as displayName from '../../profile/displayName';
import type {Event} from 'nostr-tools/pure';

const ME = 'a'.repeat(64);
const BOB = 'b'.repeat(64);
const messages: Event[] = [
  {id: 'm1', pubkey: BOB, created_at: 1, kind: 9, tags: [['h', 'g1']], content: 'hi group', sig: 's'},
];

const CAROL = 'c'.repeat(64);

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
    onAddMember: jest.fn(),
    onEditGroup: jest.fn(),
    onApprove: jest.fn(),
    onDeny: jest.fn(),
    onDelete: jest.fn(),
    onTransfer: jest.fn(),
    onPostChat: jest.fn(),
    onReply: jest.fn(),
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
    tree.root.findAll(n => n.props.accessibilityLabel === 'group-info')[0]!.props.onPress();
  });
  expect(tree.root.findAll(n => n.props.accessibilityLabel === `kick-${BOB}`).length).toBeGreaterThan(0);
  expect(tree.root.findAll(n => n.props.accessibilityLabel === `kick-${ME}`)).toHaveLength(0);
});

it('kicking a member invokes onKick with their pubkey', () => {
  const props = base();
  const tree = render(props);
  act(() => {
    tree.root.findAll(n => n.props.accessibilityLabel === 'group-info')[0]!.props.onPress();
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
    tree.root.findAll(n => n.props.accessibilityLabel === 'group-info')[0]!.props.onPress();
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
  // Second arg is the optional reply target — undefined for a plain (non-reply) send.
  expect(props.onPostChat).toHaveBeenCalledWith('hello', undefined);
});

it('an admin sees Promote for non-admin members and Demote for admins', () => {
  // ME is admin, BOB is plain member, CAROL is also admin.
  const props = {...base(), members: [ME, BOB, CAROL], admins: [ME, CAROL]};
  const tree = render(props);
  act(() => {
    tree.root.findAll(n => n.props.accessibilityLabel === 'group-info')[0]!.props.onPress();
  });
  // Promote shown for BOB (non-admin).
  expect(tree.root.findAll(n => n.props.accessibilityLabel === `promote-${BOB}`).length).toBeGreaterThan(0);
  // Demote shown for CAROL (admin, not self).
  expect(tree.root.findAll(n => n.props.accessibilityLabel === `demote-${CAROL}`).length).toBeGreaterThan(0);
  // No promote/demote for self (ME).
  expect(tree.root.findAll(n => n.props.accessibilityLabel === `promote-${ME}`)).toHaveLength(0);
  expect(tree.root.findAll(n => n.props.accessibilityLabel === `demote-${ME}`)).toHaveLength(0);
});

it('pressing Promote calls onAddMember(pubkey, true)', () => {
  const props = base(); // BOB is plain member
  const tree = render(props);
  act(() => {
    tree.root.findAll(n => n.props.accessibilityLabel === 'group-info')[0]!.props.onPress();
  });
  act(() => {
    tree.root.findAll(n => n.props.accessibilityLabel === `promote-${BOB}`)[0]!.props.onPress();
  });
  expect(props.onAddMember).toHaveBeenCalledWith(BOB, true);
});

it('the Edit button is shown for admins and hidden for non-admins', () => {
  // Edit now lives in the group-info sheet — open it first.
  const adminTree = render(base());
  adminTree.root.findAll(n => n.props.accessibilityLabel === 'group-info')[0]!.props.onPress();
  expect(adminTree.root.findAll(n => n.props.accessibilityLabel === 'edit-group').length).toBeGreaterThan(0);
  const memberTree = render({...base(), isAdmin: false});
  memberTree.root.findAll(n => n.props.accessibilityLabel === 'group-info')[0]!.props.onPress();
  expect(memberTree.root.findAll(n => n.props.accessibilityLabel === 'edit-group')).toHaveLength(0);
});

it('an admin sees pending join requests with Approve/Deny', () => {
  const props = {...base(), pending: [CAROL]};
  const tree = render(props);
  expect(tree.root.findAll(n => n.props.accessibilityLabel === `approve-${CAROL}`).length).toBeGreaterThan(0);
  act(() => {
    tree.root.findAll(n => n.props.accessibilityLabel === `approve-${CAROL}`)[0]!.props.onPress();
  });
  expect(props.onApprove).toHaveBeenCalledWith(CAROL);
});

it('group chats no longer expose an inline reply affordance', () => {
  // The kind-12 inline reply was removed from group chats (private/broadcast channels get the
  // channel comment section instead). A plain group-chat message shows no reply control.
  const tree = render(base());
  expect(tree.root.findAll(n => n.props.accessibilityLabel === 'reply-m1')).toHaveLength(0);
});

it('isolates composer keystrokes — typing a message does NOT re-render the memoized rows', () => {
  // decodeNameHeader runs once per chat bubble's body on render. renderRow is stabilized with
  // useCallback (draft is NOT a dep) and MessageItem is React.memo'd, so a keystroke must not churn
  // the rendered rows (parity with ChannelView's equivalent test).
  const spy = jest.spyOn(displayName, 'decodeNameHeader');
  const tree = render(base());
  const baseline = spy.mock.calls.length;
  expect(baseline).toBeGreaterThan(0); // the message decoded its body on mount

  const input = tree.root
    .findAll(n => n.props.accessibilityLabel === 'group-composer')[0];
  expect(input).toBeDefined();
  act(() => { input!.props.onChangeText('h'); });
  act(() => { input!.props.onChangeText('hi'); });

  // No row re-decoded → the visible MessageItems did not re-render on the keystrokes.
  expect(spy.mock.calls.length).toBe(baseline);
  spy.mockRestore();
});

it('the Add member button is shown inside the member panel for admins', () => {
  const tree = render(base());
  act(() => {
    tree.root.findAll(n => n.props.accessibilityLabel === 'group-info')[0]!.props.onPress();
  });
  expect(tree.root.findAll(n => n.props.accessibilityLabel === 'add-member').length).toBeGreaterThan(0);
});
