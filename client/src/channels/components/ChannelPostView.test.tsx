import 'react-native';
import React from 'react';
import {Alert} from 'react-native';
import renderer, {act} from 'react-test-renderer';
import {generateSecretKey, getPublicKey, type Event} from 'nostr-tools/pure';
import {ChannelPostView} from './ChannelPostView';
import type {CommentNode} from '../../feed/thread';
import {toBlindEvent} from '../../blind/blindPost';
import {setActiveCommunityKey} from '../../blind/communityKey';
import {clearAuthorCache} from '../../blind/identity';
import {mintGroupKey} from '../groupCrypto';
import type {Token} from '../../blind/wallet';

const communityKey = mintGroupKey();
const token: Token = {token: Uint8Array.of(1), sig: Uint8Array.of(2)};

function nodeFor(event: CommentNode['event']): CommentNode {
  return {event, depth: 0, children: []};
}

const post: Event = {
  id: 'post1',
  pubkey: 'a'.repeat(64),
  created_at: 900,
  kind: 1,
  tags: [],
  content: 'the post',
  sig: 's',
};

function renderView(thread: CommentNode[], extra: Partial<React.ComponentProps<typeof ChannelPostView>> = {}) {
  let tree!: renderer.ReactTestRenderer;
  act(() => {
    tree = renderer.create(
      <ChannelPostView
        channelName="general"
        message={post}
        isOwner={false}
        repliesEnabled
        onBack={() => {}}
        reactionEmojis={[]}
        reactionEvents={[]}
        thread={thread}
        {...extra}
      />,
    );
  });
  return tree;
}

describe('ChannelPostView inline Comment renderer — blind-post author resolution (bug #7)', () => {
  beforeEach(() => {
    clearAuthorCache();
    setActiveCommunityKey(communityKey);
  });
  afterAll(() => setActiveCommunityKey(null));

  it('resolves a blind comment to its real author name/gradient, not the throwaway signer', () => {
    const authorSk = generateSecretKey();
    const authorPk = getPublicKey(authorSk);
    const ev = toBlindEvent(
      {kind: 1111, created_at: 1000, tags: [], content: 'hi there'},
      [token],
      authorSk,
      communityKey,
      {name: 'alice', gradient: 'L135:7ec8ff,8a5bd0'},
    );
    expect(ev.pubkey).not.toBe(authorPk); // signed by a throwaway key

    const getAuthorName = jest.fn(() => 'fallback-name');
    const tree = renderView([nodeFor(ev)], {getAuthorName});

    const json = JSON.stringify(tree.toJSON());
    expect(json).toContain('alice');
    // The fallback name lookup (keyed by pubkey) must never be consulted once the blind attribution
    // resolves — otherwise a real name could be shadowed by a stale phonebook entry.
    expect(getAuthorName).not.toHaveBeenCalledWith(ev.pubkey);
  });

  it('falls back to the name callback (keyed by the RESOLVED author) for a non-blind comment', () => {
    const ev: Event = {
      id: 'c1',
      pubkey: 'b'.repeat(64),
      created_at: 1000,
      kind: 1111,
      tags: [],
      content: 'plain comment',
      sig: 's',
    };
    const getAuthorName = jest.fn((pk: string) => (pk === ev.pubkey ? 'bob' : undefined));
    const tree = renderView([nodeFor(ev)], {getAuthorName});
    expect(JSON.stringify(tree.toJSON())).toContain('bob');
    expect(getAuthorName).toHaveBeenCalledWith(ev.pubkey);
  });

  it('the "Author" badge matches the RESOLVED author against the post author, not the throwaway signer', () => {
    const authorSk = generateSecretKey();
    const authorPk = getPublicKey(authorSk);
    const ev = toBlindEvent(
      {kind: 1111, created_at: 1000, tags: [], content: 'op comment'},
      [token],
      authorSk,
      communityKey,
      {name: 'dave'},
    );
    const opPost: Event = {...post, pubkey: authorPk};
    const tree = renderView([nodeFor(ev)], {message: opPost});
    expect(JSON.stringify(tree.toJSON())).toContain('Author');
  });

  it('moderation acts on the RESOLVED author, not the throwaway signer', () => {
    const authorSk = generateSecretKey();
    const authorPk = getPublicKey(authorSk);
    const ev = toBlindEvent(
      {kind: 1111, created_at: 1000, tags: [], content: 'hide me'},
      [token],
      authorSk,
      communityKey,
      {name: 'carol'},
    );
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => {
      const hide = (buttons as {text?: string; onPress?: () => void}[] | undefined)?.find(
        b => b.text === 'Hide comment',
      );
      hide?.onPress?.();
    });
    const onModerate = jest.fn();
    const tree = renderView([nodeFor(ev)], {canModerate: true, onModerate});
    const more = tree.root.findByProps({accessibilityLabel: 'comment-more'});
    act(() => {
      more.props.onPress();
    });
    expect(onModerate).toHaveBeenCalledWith(ev.id, authorPk, 'hide');
    alertSpy.mockRestore();
  });
});
