// theme.ts pulls in async-storage, which has no Jest mock in this repo; stub it.
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
// RichText → LinkChip imports the clipboard native module, which has no Jest mock; stub it.
jest.mock('@react-native-clipboard/clipboard', () => ({setString: jest.fn(), getString: jest.fn()}), {virtual: true});
// LinkChip → SafeWebView imports react-native-webview (ESM, untransformed in tests); stub it.
jest.mock('react-native-webview', () => ({WebView: () => null}), {virtual: true});

// B12: wrap the real ChatBubble so its rendered props can be inspected — verifies GroupView's plain
// chat row maps onLookupEvent/onOpenRef onto ChatBubble's onLookupEvent/onOpenNostrPost, without
// having to re-derive RichText's own embed-rendering (already covered by ChatBubble.test.tsx).
// eslint-disable-next-line no-var
var mockChatBubbleProps: Array<Record<string, unknown>> = [];
jest.mock('./primitives', () => {
  const actual = jest.requireActual('./primitives');
  return {
    ...actual,
    ChatBubble: (props: Record<string, unknown>) => {
      mockChatBubbleProps.push(props);
      return actual.ChatBubble(props);
    },
  };
});

import 'react-native';
import React from 'react';
import renderer, {act} from 'react-test-renderer';
import Clipboard from '@react-native-clipboard/clipboard';
import {GroupView, type GroupViewProps} from './GroupView';
import * as displayName from '../../profile/displayName';
import {saveSpaceEmbed, removeEmbed} from '../savedEmbeds';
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

function render(props: GroupViewProps): renderer.ReactTestRenderer {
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

it('copies a nostr:-prefixed link from a plain group-chat bubble\'s ⋯ menu (B12)', () => {
  // The fixture message id ('m1') isn't valid 64-hex, so the helper takes its bare-id fallback path
  // — still asserting the bug fix that matters here: EVERY branch is nostr:-prefixed, where the
  // pre-fix code called nip19.neventEncode directly with no scheme at all.
  const tree = render(base());
  act(() => {
    tree.root.findAll(n => n.props.accessibilityLabel === 'message actions')[0]!.props.onPress();
  });
  act(() => {
    tree.root.findAll(n => n.props.accessibilityLabel === 'copy-link-m1')[0]!.props.onPress();
  });
  expect(Clipboard.setString).toHaveBeenCalledWith(expect.stringMatching(/^nostr:/));
});

it('copies a stiq://channel/ invite link from the INVITE A MEMBER card', () => {
  const props = {...base(), isPrivate: true, onInviteMember: jest.fn()};
  const tree = render(props);
  act(() => {
    tree.root.findAll(n => n.props.accessibilityLabel === 'group-info')[0]!.props.onPress();
  });
  act(() => {
    tree.root.findAll(n => n.props.accessibilityLabel === 'copy-invite-link')[0]!.props.onPress();
  });
  expect(Clipboard.setString).toHaveBeenCalledWith(expect.stringMatching(/^stiq:\/\/channel\/g1$/));
  // The button schedules a 2s "Copied ✓" reset timer; unmount so it can't fire against a torn-down
  // tree once this test is done (a leaked real timer otherwise crashes the runner — see PostCard.test.tsx).
  act(() => { tree.unmount(); });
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

describe('add-member contact picker (phone book)', () => {
  // Open the group-info sheet, then the Add-member modal.
  function openAddMember(tree: renderer.ReactTestRenderer): void {
    act(() => {
      tree.root.findAll(n => n.props.accessibilityLabel === 'group-info')[0]!.props.onPress();
    });
    act(() => {
      tree.root.findAll(n => n.props.accessibilityLabel === 'add-member')[0]!.props.onPress();
    });
  }
  // The npub TextInput (distinguished from the picker's search box by its placeholder).
  const npubInput = (tree: renderer.ReactTestRenderer) =>
    tree.root.findAll(n => n.props.placeholder === 'Hex pubkey or npub…')[0]!;

  it('shows no ✏️ pick-contact button when onGetPhonebook is not provided', () => {
    const tree = render(base());
    openAddMember(tree);
    expect(tree.root.findAll(n => n.props.accessibilityLabel === 'pick-contact')).toHaveLength(0);
  });

  it('picking a contact fills the npub field with its hex, excludes existing members, and does NOT auto-add', () => {
    // Phone book offers CAROL (not a member) and BOB (already a member → must be excluded).
    const onGetPhonebook = jest.fn(() => [
      {pubkey: CAROL, npub: 'npub1carol', name: 'Carol', gradient: null},
      {pubkey: BOB, npub: 'npub1bob', name: 'Bob', gradient: null},
    ]);
    const props = {...base(), onGetPhonebook}; // members: [ME, BOB]
    const tree = render(props);
    openAddMember(tree);

    // Open the picker — the phone book is fetched on-demand, exactly once.
    act(() => {
      tree.root.findAll(n => n.props.accessibilityLabel === 'pick-contact')[0]!.props.onPress();
    });
    expect(onGetPhonebook).toHaveBeenCalledTimes(1);

    // BOB (already a member) is filtered out; CAROL is offered.
    expect(tree.root.findAll(n => n.props.accessibilityLabel === `pick-contact-${BOB}`)).toHaveLength(0);
    act(() => {
      tree.root.findAll(n => n.props.accessibilityLabel === `pick-contact-${CAROL}`)[0]!.props.onPress();
    });

    // The npub field now holds CAROL's 64-char lowercase hex; nothing was added (fill-only).
    expect(npubInput(tree).props.value).toBe(CAROL);
    expect(props.onAddMember).not.toHaveBeenCalled();
  });
});

// B6: status-pill parity — a broadcast/private-channel message renders BroadcastCard, which owns
// the SendProgress status pill; GroupView just has to plumb sendStatus/sendReasons/onRetry/onCancel
// through to it, mirroring ChannelView.
describe('send-status pill parity (B6)', () => {
  function broadcastProps(extra: Partial<GroupViewProps> = {}) {
    return {
      ...base(),
      broadcast: true,
      messages: [{id: 'm1', pubkey: ME, created_at: 1, kind: 9, tags: [], content: 'hello', sig: 's'}] as Event[],
      ...extra,
    };
  }

  it('renders the failed pill + relay reason + Retry/Cancel when sendStatus/sendReasons are provided', () => {
    const onRetry = jest.fn();
    const onCancel = jest.fn();
    const tree = render(broadcastProps({
      sendStatus: new Map([['m1', 'failed']]),
      sendReasons: new Map([['m1', 'blocked: rejected']]),
      onRetry,
      onCancel,
    }));
    const text = allText(tree);
    expect(text).toContain('failed');
    expect(text).toContain('blocked: rejected');
    expect(text).toContain('Retry');
    expect(text).toContain('Cancel');
  });

  it('renders no status pill at all when sendStatus is omitted', () => {
    const tree = render(broadcastProps());
    expect(allText(tree)).not.toContain('failed');
  });

  it('Retry/Cancel call back with the message id', () => {
    const onRetry = jest.fn();
    const onCancel = jest.fn();
    const tree = render(broadcastProps({sendStatus: new Map([['m1', 'failed']]), onRetry, onCancel}));
    // Match the Pressable itself (its `children` prop is the un-rendered <Text>Retry</Text> element)
    // rather than assuming a fixed parent/child shape inside Pressable's own implementation.
    const findByLabel = (label: string) =>
      tree.root.findAll(
        n => typeof n.props.onPress === 'function' && n.props.children?.props?.children === label,
      )[0]!;
    act(() => { findByLabel('Retry').props.onPress(); });
    expect(onRetry).toHaveBeenCalledWith('m1');
    act(() => { findByLabel('Cancel').props.onPress(); });
    expect(onCancel).toHaveBeenCalledWith('m1');
  });
});

// B12: the plain-chat bubble path forwards onLookupEvent/onOpenRef into ChatBubble (mapped onto
// its onLookupEvent/onOpenNostrPost props) so REFERENCED embeds inside DM-style group bubbles work.
it('maps onLookupEvent/onOpenRef onto the chat bubble for a plain (non-broadcast) group message', () => {
  mockChatBubbleProps.length = 0;
  const onLookupEvent = jest.fn(() => null);
  const onOpenRef = jest.fn();
  render({...base(), onLookupEvent, onOpenRef});
  expect(mockChatBubbleProps).toHaveLength(1);
  expect(mockChatBubbleProps[0]!.onLookupEvent).toBe(onLookupEvent);
  expect(mockChatBubbleProps[0]!.onOpenNostrPost).toBe(onOpenRef);
});

// B3: scroll-back pagination hook — onEndReached fires onLoadOlder, guarded against refiring for
// an unchanged message set within the debounce window.
describe('onLoadOlder pagination hook (B3)', () => {
  function findChatList(tree: renderer.ReactTestRenderer) {
    return tree.root.findAll(n => typeof n.props.onEndReached === 'function' && Array.isArray(n.props.data))[0]!;
  }

  it('fires onLoadOlder when the list reaches its end', () => {
    const onLoadOlder = jest.fn();
    const tree = render({...base(), onLoadOlder});
    act(() => { findChatList(tree).props.onEndReached(); });
    expect(onLoadOlder).toHaveBeenCalledTimes(1);
  });

  it('does not refire for the same message set within the debounce window', () => {
    const onLoadOlder = jest.fn();
    const tree = render({...base(), onLoadOlder});
    act(() => { findChatList(tree).props.onEndReached(); });
    act(() => { findChatList(tree).props.onEndReached(); });
    expect(onLoadOlder).toHaveBeenCalledTimes(1);
  });

  it('is allowed to refire once the message count has grown (a page landed)', () => {
    const onLoadOlder = jest.fn();
    const props = {...base(), onLoadOlder};
    const tree = render(props);
    act(() => { findChatList(tree).props.onEndReached(); });
    expect(onLoadOlder).toHaveBeenCalledTimes(1);
    const grown = [...messages, {id: 'm2', pubkey: BOB, created_at: 2, kind: 9, tags: [['h', 'g1']], content: 'older', sig: 's'} as Event];
    act(() => {
      tree.update(<GroupView {...props} messages={grown} />);
    });
    act(() => { findChatList(tree).props.onEndReached(); });
    expect(onLoadOlder).toHaveBeenCalledTimes(2);
  });
});

// No.13b (group parity): swipe-to-reply must focus the composer, mirroring ConversationView.
it('focuses the composer input when a group-chat swipe-to-reply begins', () => {
  const {SwipeToReply} = jest.requireActual('./primitives') as typeof import('./primitives');
  const tree = render(base());

  const input = tree.root.findAll(n => n.props.accessibilityLabel === 'group-composer')[0]!;
  expect(typeof (input.instance as {focus?: unknown} | null)?.focus).toBe('function');
  const focusSpy = jest.spyOn(input.instance as {focus: () => void}, 'focus');

  const swipeRows = tree.root.findAllByType(SwipeToReply);
  expect(swipeRows.length).toBeGreaterThan(0);
  act(() => {
    swipeRows[0]!.props.onReply();
  });

  expect(focusSpy).toHaveBeenCalled();
  focusSpy.mockRestore();
});

// CHUNK 5: a saved PRIVATE SPACE embed (kind 39000) must show up in the composer's "SAVED · TAP TO
// EMBED" picker as a channel-card row (label + name, no post snippet) and insert the stiq:space:…
// token verbatim — never an nostr:nevent… link, which would silently drop the carried name.
describe('saved PRIVATE SPACE embed picker (stiq:space token, not nevent)', () => {
  /** Walk UP from a matching title Text node to the nearest onPress ancestor (see FullMessageEditor
   *  savedEmbeds tests for why searching top-down from every onPress node picks the sheet backdrop
   *  instead of the row). */
  function pressRow(tree: renderer.ReactTestRenderer, title: string): void {
    const textNode = tree.root.findAll(n => (n.type as unknown) === 'Text' && n.props.children === title)[0];
    if (!textNode) throw new Error(`no saved row titled "${title}"`);
    let node: typeof textNode | null = textNode.parent;
    while (node && typeof node.props?.onPress !== 'function') node = node.parent;
    if (!node) throw new Error(`no pressable ancestor for "${title}"`);
    act(() => { node!.props.onPress(); });
  }

  const spaceOwner = 'e'.repeat(64);

  afterEach(async () => {
    await removeEmbed(`39000:${spaceOwner}:inner`);
  });

  it('renders a PRIVATE SPACE row and appends the stiq:space token (not nevent) to the draft', async () => {
    await saveSpaceEmbed({id: 'inner', owner: spaceOwner, name: 'Inner Circle'}, 1);

    let tree: renderer.ReactTestRenderer | undefined;
    await act(async () => {
      tree = renderer.create(<GroupView {...base()} />);
    });

    act(() => { tree!.root.findAll(n => n.props.accessibilityLabel === 'composer-add')[0]!.props.onPress(); });
    act(() => { tree!.root.findAll(n => n.props.accessibilityLabel === 'composer-add-Embed a post')[0]!.props.onPress(); });

    const text = allText(tree!);
    expect(text).toContain('PRIVATE SPACE');
    expect(text).toContain('Inner Circle');

    pressRow(tree!, 'Inner Circle');

    const input = tree!.root.findAll(n => n.props.accessibilityLabel === 'group-composer')[0]!;
    const value = input.props.value as string;
    expect(value.startsWith('stiq:space:')).toBe(true);
    expect(value).not.toContain('nevent');
  });
});
