import 'react-native';
import React from 'react';
import {Alert, Pressable} from 'react-native';
import renderer, {act} from 'react-test-renderer';
import {generateSecretKey, getPublicKey} from 'nostr-tools/pure';
import {CommentThread} from './CommentThread';
import type {CommentNode} from '../../../feed/thread';
import {toBlindEvent} from '../../../blind/blindPost';
import {setActiveCommunityKey} from '../../../blind/communityKey';
import {clearAuthorCache} from '../../../blind/identity';
import {newTokenKeypair} from '../../../blind/holderProof';
import {mintGroupKey} from '../../groupCrypto';
import type {Token} from '../../../blind/wallet';

const communityKey = mintGroupKey();
// P3 holder-bound: `token` must be the real BIP-340 pubkey of `secret` (see holderProof.ts) — a
// mismatched pair fails the holder-binding check and author resolution falls back to the signer.
const {q, Q} = newTokenKeypair();
const token: Token = {token: Q, sig: Uint8Array.of(2), secret: q};

function nodeFor(event: CommentNode['event']): CommentNode {
  return {event, depth: 0, children: []};
}

function renderTree(nodes: CommentNode[], extra: Partial<React.ComponentProps<typeof CommentThread>> = {}) {
  let tree!: renderer.ReactTestRenderer;
  act(() => {
    tree = renderer.create(<CommentThread nodes={nodes} {...extra} />);
  });
  return tree;
}

describe('CommentThread — blind-post author resolution (bug #7)', () => {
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
    const tree = renderTree([nodeFor(ev)], {getAuthorName});

    const text = tree.toJSON();
    const json = JSON.stringify(text);
    expect(json).toContain('alice');
    // The fallback name lookup (keyed by pubkey) must never be consulted once the blind attribution
    // resolves — otherwise a real name could be shadowed by a stale phonebook entry.
    expect(getAuthorName).not.toHaveBeenCalledWith(ev.pubkey);
  });

  it('falls back to the name/gradient callbacks (keyed by the RESOLVED author) for a non-blind comment', () => {
    const ev = {
      id: 'c1',
      pubkey: 'b'.repeat(64),
      created_at: 1000,
      kind: 1111,
      tags: [],
      content: 'plain comment',
      sig: 's',
    };
    const getAuthorName = jest.fn((pk: string) => (pk === ev.pubkey ? 'bob' : undefined));
    const tree = renderTree([nodeFor(ev)], {getAuthorName});
    expect(JSON.stringify(tree.toJSON())).toContain('bob');
    expect(getAuthorName).toHaveBeenCalledWith(ev.pubkey);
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
        b => b.text === 'Hide',
      );
      hide?.onPress?.();
    });
    const onModerate = jest.fn();
    const tree = renderTree([nodeFor(ev)], {canModerate: true, onModerate});
    act(() => {
      tree.root.findByType(Pressable).props.onPress();
    });
    expect(onModerate).toHaveBeenCalledWith(ev.id, authorPk, 'hide');
    alertSpy.mockRestore();
  });
});
