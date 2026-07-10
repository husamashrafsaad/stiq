import 'react-native';
import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {ChatBubble} from './ChatBubble';

// B12 routing: ChatBubble must forward the SAME two callback prop names RichText declares
// (onLookupEvent/onOpenNostrPost) into every RichText call — stub RichText so we can inspect
// exactly what it was handed, independent of RichText's own (separately-tested) rendering.
const capturedProps: Array<Record<string, unknown>> = [];
jest.mock('../../../feed/components/RichText', () => ({
  RichText: (props: Record<string, unknown>) => {
    capturedProps.push(props);
    const ReactLib = require('react');
    const {Text} = require('react-native');
    return ReactLib.createElement(Text, null, 'rich-text-stub');
  },
}));

beforeEach(() => {
  capturedProps.length = 0;
});

function render(props: React.ComponentProps<typeof ChatBubble>): renderer.ReactTestRenderer {
  let tree: renderer.ReactTestRenderer | undefined;
  act(() => {
    tree = renderer.create(<ChatBubble {...props} />);
  });
  return tree!;
}

describe('ChatBubble → RichText embed routing (B12)', () => {
  it('forwards onLookupEvent/onOpenNostrPost into RichText for an outgoing (mine) bubble', () => {
    const onLookupEvent = jest.fn();
    const onOpenNostrPost = jest.fn();
    render({mine: true, content: 'hello nostr:nevent1xyz', onLookupEvent, onOpenNostrPost});
    expect(capturedProps).toHaveLength(1);
    expect(capturedProps[0]!.onLookupEvent).toBe(onLookupEvent);
    expect(capturedProps[0]!.onOpenNostrPost).toBe(onOpenNostrPost);
  });

  it('forwards onLookupEvent/onOpenNostrPost into RichText for an incoming (theirs) bubble', () => {
    const onLookupEvent = jest.fn();
    const onOpenNostrPost = jest.fn();
    render({mine: false, content: 'hey there', senderName: 'Bob', onLookupEvent, onOpenNostrPost});
    expect(capturedProps).toHaveLength(1);
    expect(capturedProps[0]!.onLookupEvent).toBe(onLookupEvent);
    expect(capturedProps[0]!.onOpenNostrPost).toBe(onOpenNostrPost);
  });

  it('omitting the callbacks leaves RichText with undefined (never dead-wires a stray function)', () => {
    render({mine: true, content: 'hello'});
    expect(capturedProps[0]!.onLookupEvent).toBeUndefined();
    expect(capturedProps[0]!.onOpenNostrPost).toBeUndefined();
  });
});
