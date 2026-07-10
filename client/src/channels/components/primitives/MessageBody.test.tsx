import 'react-native';
import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {Pressable} from 'react-native';
import {MessageBody} from './MessageBody';
import {encodeSpaceEmbed} from '../../spaceEmbed';

/**
 * Chunk 2 — MessageBody (channel/group message bodies) must extract a `stiq:space:…` token
 * alongside nostr: refs/http links and route it to ReferencedCard, which renders the offline
 * channel/space card and taps through with the FULL raw token.
 */
describe('MessageBody — stiq:space token extraction (chunk 2)', () => {
  const token = encodeSpaceEmbed({kind: 30311, owner: 'a'.repeat(64), identifier: 'd', name: 'General', private: false});

  it('extracts a stiq:space token from a mixed body and renders the carried name as a card', () => {
    let tree: renderer.ReactTestRenderer | undefined;
    act(() => {
      tree = renderer.create(<MessageBody content={`check this out ${token} thanks`} />);
    });
    const json = JSON.stringify(tree!.toJSON());
    expect(json).toContain('check this out');
    expect(json).toContain('thanks');
    expect(json).toContain('General');
    expect(json).not.toContain('stiq:space:');
  });

  it('taps through to onOpenRef with the FULL raw token', () => {
    const onOpenRef = jest.fn();
    let tree: renderer.ReactTestRenderer | undefined;
    act(() => {
      tree = renderer.create(<MessageBody content={`join here ${token}`} onOpenRef={onOpenRef} />);
    });
    tree!.root.findByType(Pressable).props.onPress();
    expect(onOpenRef).toHaveBeenCalledWith(token);
  });

  it('still handles an ordinary nostr: ref alongside plain text (existing behavior preserved)', () => {
    const nevent = 'nostr:nevent1qqstna2yrezu5wghjvswqqculvvwxsrcvu7uc0f78gan4xqhvz49d9spr3mhxue69uhkummnw3ezuamfdejsyg8s7cpm4dyv';
    let tree: renderer.ReactTestRenderer | undefined;
    act(() => {
      tree = renderer.create(<MessageBody content={`look ${nevent} at this`} />);
    });
    const json = JSON.stringify(tree!.toJSON());
    expect(json).toContain('look');
    expect(json).toContain('at this');
  });

  it('renders no card (graceful) for a garbage stiq:space token, keeping surrounding text', () => {
    const garbage = 'stiq:space:zzz-not-valid-base64url-json';
    let tree: renderer.ReactTestRenderer | undefined;
    expect(() => {
      act(() => {
        tree = renderer.create(<MessageBody content={`before ${garbage} after`} />);
      });
    }).not.toThrow();
    const json = JSON.stringify(tree!.toJSON());
    expect(json).toContain('before');
    expect(json).toContain('after');
    expect(json).not.toContain('stiq:space:');
  });
});
