/**
 * Chunk 3 (MainScreen wiring for `stiq:space:…` tokens) — openEmbedTarget's space-ref branch, the
 * compact request-to-join dialog, and the ChannelDetail "Save to embed" wiring.
 *
 * See stiq-13-bug-megafix handoff (chunk 3 / space embed nav) for the pinned contracts this
 * exercises: client/src/channels/spaceEmbed.ts (encode/parse) and savedEmbeds.ts (save*Embed).
 */
import 'react-native';
import React from 'react';
import {Modal} from 'react-native';
import renderer, {act} from 'react-test-renderer';
import {MainScreen, type MainScreenProps} from './MainScreen';
import {FeedList} from '../../feed/components/FeedList';
import {GroupView} from '../../channels/components/GroupView';
import {ChannelView} from '../../channels/components/ChannelView';
import {ChannelDetail} from '../../channels/components/ChannelDetail';
import {encodeSpaceEmbed} from '../../channels/spaceEmbed';
import type {Channel} from '../../channels/channels';

const noop = (): void => undefined;
const OWNER = 'a'.repeat(64);
const emptyFeed = {items: [], log: []};

const baseProps: Partial<MainScreenProps> = {
  currentUserPubkey: OWNER,
  isModerator: false,
  sendStatus: new Map(),
  onVote: noop,
  onCreateChannel: noop,
  onPostToChannel: noop,
  onGetThread: () => [],
  onSubmit: noop,
  onSendDm: noop,
};

function safeStringify(tree: renderer.ReactTestRenderer): string {
  return JSON.stringify(
    tree.toJSON(),
    (seen => (_k: string, v: unknown) => {
      if (v && typeof v === 'object') {
        if (seen.has(v)) return undefined;
        seen.add(v);
      }
      return v;
    })(new WeakSet<object>()),
  );
}

// NOTE on RN's jest Modal mock (node_modules/react-native/jest/mockModal.js): a <Modal visible={x}>
// renders `null` (children NOT in the tree at all) whenever `visible` is exactly `false` — matching
// real Modal/Android behavior. So "always-mounted" means the <Modal> ELEMENT stays in the JSX (never
// conditionally `{x && <Modal visible>}`), not that its content is queryable while closed. Content
// assertions below only run once the dialog has been opened (visible === true).

/** Every currently-VISIBLE Modal in the tree (there may be several — GroupView/ChannelView/
 *  ChannelDetail each mount their own internal sheets unconditionally too). */
function visibleModals(tree: renderer.ReactTestRenderer): renderer.ReactTestInstance[] {
  return tree.root.findAllByType(Modal).filter(m => m.props.visible === true);
}

/** The one visible Modal whose subtree contains `text` (the join dialog, once opened). */
function visibleModalContaining(tree: renderer.ReactTestRenderer, text: string): renderer.ReactTestInstance {
  const candidates = visibleModals(tree).filter(m => {
    const texts = m.findAll(n => typeof n.children?.[0] === 'string').map(n => n.children![0] as string);
    return texts.some(t => t === text);
  });
  expect(candidates).toHaveLength(1);
  return candidates[0]!;
}

describe('openEmbedTarget — stiq:space: public channel token', () => {
  it('opens the channel when its coordinate is already followed', () => {
    const owner = OWNER;
    const channels: Channel[] = [{id: `30311:${owner}:d1`, owner, name: 'General'}];
    const token = encodeSpaceEmbed({kind: 30311, owner, identifier: 'd1', name: 'General', private: false});

    let tree!: renderer.ReactTestRenderer;
    act(() => {
      tree = renderer.create(
        <MainScreen
          {...(baseProps as MainScreenProps)}
          feed={emptyFeed}
          inbox={[]}
          channels={channels}
          onGetChannelMessages={() => []}
        />,
      );
    });

    const feedList = tree.root.findByType(FeedList);
    act(() => {
      (feedList.props.onOpenNostrPost as (id: string) => void)(token);
    });

    expect(tree.root.findAllByType(FeedList)).toHaveLength(0);
    expect(tree.root.findByType(ChannelView).props.channel.id).toBe(`30311:${owner}:d1`);
  });

  it('best-effort auto-follows an unknown public channel coordinate (no dedicated resolve prop yet)', () => {
    const owner = OWNER;
    const token = encodeSpaceEmbed({kind: 30311, owner, identifier: 'd9', name: 'Unknown', private: false});
    const onSubscribeChannel = jest.fn();

    let tree!: renderer.ReactTestRenderer;
    act(() => {
      tree = renderer.create(
        <MainScreen
          {...(baseProps as MainScreenProps)}
          feed={emptyFeed}
          inbox={[]}
          channels={[]}
          onGetChannelMessages={() => []}
          onSubscribeChannel={onSubscribeChannel}
        />,
      );
    });

    const feedList = tree.root.findByType(FeedList);
    act(() => {
      (feedList.props.onOpenNostrPost as (id: string) => void)(token);
    });

    expect(onSubscribeChannel).toHaveBeenCalledWith(`30311:${owner}:d9`);
  });
});

describe('openEmbedTarget — stiq:space: private group token', () => {
  it('opens the group directly when the viewer is already a member/tracked', () => {
    const owner = OWNER;
    const groups = [{id: 'g1', name: 'Builders', memberCount: 2, isAdmin: false}];
    const token = encodeSpaceEmbed({kind: 39000, owner, identifier: 'g1', name: 'Builders', private: true});

    let tree!: renderer.ReactTestRenderer;
    act(() => {
      tree = renderer.create(
        <MainScreen
          {...(baseProps as MainScreenProps)}
          feed={emptyFeed}
          inbox={[]}
          channels={[]}
          groups={groups}
          onGetChannelMessages={() => []}
        />,
      );
    });

    const feedList = tree.root.findByType(FeedList);
    act(() => {
      (feedList.props.onOpenNostrPost as (id: string) => void)(token);
    });

    expect(tree.root.findAllByType(FeedList)).toHaveLength(0);
    expect(tree.root.findByType(GroupView).props.groupId).toBe('g1');
  });

  it('opens the compact request-to-join dialog (carrying the token name) for a non-member', () => {
    const owner = OWNER;
    const token = encodeSpaceEmbed({kind: 39000, owner, identifier: 'g2', name: 'Secret Society', private: true});

    let tree!: renderer.ReactTestRenderer;
    act(() => {
      tree = renderer.create(
        <MainScreen
          {...(baseProps as MainScreenProps)}
          feed={emptyFeed}
          inbox={[]}
          channels={[]}
          groups={[]}
          onGetChannelMessages={() => []}
        />,
      );
    });

    // Not opened yet — no Modal in the tree is currently visible.
    expect(visibleModals(tree)).toHaveLength(0);

    const feedList = tree.root.findByType(FeedList);
    act(() => {
      (feedList.props.onOpenNostrPost as (id: string) => void)(token);
    });

    expect(tree.root.findAllByType(GroupView)).toHaveLength(0);
    const modal = visibleModalContaining(tree, 'Request to join');
    expect(modal.props.visible).toBe(true);
    expect(safeStringify(tree)).toContain('Secret Society');
    expect(safeStringify(tree)).toContain('Request to join');
  });

  it('the dialog\'s button fires the join path and flips to a Requested confirmation', () => {
    const owner = OWNER;
    const token = encodeSpaceEmbed({kind: 39000, owner, identifier: 'g3', name: 'Locked Room', private: true});
    const onJoinGroup = jest.fn();

    let tree!: renderer.ReactTestRenderer;
    act(() => {
      tree = renderer.create(
        <MainScreen
          {...(baseProps as MainScreenProps)}
          feed={emptyFeed}
          inbox={[]}
          channels={[]}
          groups={[]}
          onGetChannelMessages={() => []}
          onJoinGroup={onJoinGroup}
        />,
      );
    });

    const feedList = tree.root.findByType(FeedList);
    act(() => {
      (feedList.props.onOpenNostrPost as (id: string) => void)(token);
    });

    const requestButton = tree.root.findAll(
      n => typeof n.children?.[0] === 'string' && n.children[0] === 'Request to join',
    )[0]!;
    let btn: renderer.ReactTestInstance | null = requestButton;
    while (btn && typeof btn.props.onPress !== 'function') btn = btn.parent;
    act(() => {
      (btn!.props.onPress as () => void)();
    });

    expect(onJoinGroup).toHaveBeenCalledWith('g3');
    // Query the live instance tree directly (rather than a stringified snapshot) — the button's
    // label is gone and the confirmed state + Close button have replaced it, in the SAME Modal.
    const textOf = (s: string): renderer.ReactTestInstance[] =>
      tree.root.findAll(n => typeof n.children?.[0] === 'string' && n.children[0] === s);
    expect(textOf('Request to join')).toHaveLength(0);
    expect(textOf('Close')).toHaveLength(1);
    expect(
      tree.root.findAll(
        n => typeof n.children?.[0] === 'string' && (n.children![0] as string).includes('Requested'),
      ),
    ).not.toHaveLength(0);
  });
});

describe('openEmbedTarget — a null space-embed parse falls through to existing behavior', () => {
  it('a plain feed post id (not a stiq:space: token) still opens the feed post directly', () => {
    const {toFeedItem} = jest.requireActual('../../feed/feed') as typeof import('../../feed/feed');
    const {buildPost} = jest.requireActual('../../feed/compose') as typeof import('../../feed/compose');
    const item = toFeedItem({
      ...buildPost('hello feed body', []),
      id: 'p1',
      pubkey: OWNER,
      created_at: 42,
      sig: 's',
    } as unknown as import('nostr-tools/pure').Event);

    let tree!: renderer.ReactTestRenderer;
    act(() => {
      tree = renderer.create(
        <MainScreen
          {...(baseProps as MainScreenProps)}
          feed={{items: [item], log: []}}
          inbox={[]}
          channels={[]}
          onGetChannelMessages={() => []}
        />,
      );
    });

    const feedList = tree.root.findByType(FeedList);
    act(() => {
      (feedList.props.onOpenNostrPost as (id: string) => void)('p1');
    });

    expect(safeStringify(tree)).toContain('hello feed body');
  });
});

describe('ChannelDetail onSaveToEmbed — saves the currently-open channel as a space embed', () => {
  it('is wired to the ChannelDetail mount and is a function', () => {
    const owner = OWNER;
    const channels: Channel[] = [{id: `30311:${owner}:d1`, owner, name: 'General'}];

    let tree!: renderer.ReactTestRenderer;
    act(() => {
      tree = renderer.create(
        <MainScreen
          {...(baseProps as MainScreenProps)}
          feed={emptyFeed}
          inbox={[]}
          channels={channels}
          onGetChannelMessages={() => []}
        />,
      );
    });

    // Navigate: Channels tab → open channel → open detail sheet.
    const channelsTab = tree.root.findAll(n => typeof n.children?.[0] === 'string' && n.children[0] === 'Channels')[0]!;
    let tabBtn: renderer.ReactTestInstance | null = channelsTab;
    while (tabBtn && typeof tabBtn.props.onPress !== 'function') tabBtn = tabBtn.parent;
    act(() => { (tabBtn!.props.onPress as () => void)(); });

    const generalRow = tree.root.findAll(n => typeof n.children?.[0] === 'string' && n.children[0] === 'General')[0]!;
    let rowBtn: renderer.ReactTestInstance | null = generalRow;
    while (rowBtn && typeof rowBtn.props.onPress !== 'function') rowBtn = rowBtn.parent;
    act(() => { (rowBtn!.props.onPress as () => void)(); });

    act(() => { (tree.root.findByType(ChannelView).props.onOpenDetail as () => void)(); });

    expect(typeof tree.root.findByType(ChannelDetail).props.onSaveToEmbed).toBe('function');
  });
});
