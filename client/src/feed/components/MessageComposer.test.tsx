/**
 * MessageComposer forwardRef (client-C: DM ConversationView chain, No.13b): the composer wraps
 * `React.forwardRef` exposing its internal `TextInput`, so a caller (e.g. ConversationView's
 * swipe-to-reply) can imperatively `.focus()` it. Existing ref-less callers (CommentComposer,
 * ChannelComposer) are unaffected since `ref` is optional.
 */
import 'react-native';
import React from 'react';
import {TextInput} from 'react-native';
import renderer, {act} from 'react-test-renderer';
import {MessageComposer} from './MessageComposer';

it('forwards a ref to the internal, focusable TextInput', () => {
  const ref = React.createRef<TextInput>();
  let tree: renderer.ReactTestRenderer | undefined;
  act(() => {
    tree = renderer.create(
      <MessageComposer ref={ref} value="" onChangeText={() => undefined} placeholder="Message…" onSend={() => undefined} />,
    );
  });
  expect(ref.current).not.toBeNull();
  expect(typeof ref.current?.focus).toBe('function');
  // Calling it should not throw — proves the ref is attached to a real focusable input, not a stray
  // wrapper object.
  expect(() => ref.current?.focus()).not.toThrow();
  tree!.unmount();
});

it('renders normally when no ref is passed (existing ref-less callers are unaffected)', () => {
  let tree: renderer.ReactTestRenderer | undefined;
  act(() => {
    tree = renderer.create(
      <MessageComposer value="" onChangeText={() => undefined} placeholder="Add a comment…" onSend={() => undefined} />,
    );
  });
  const input = tree!.root.findByProps({placeholder: 'Add a comment…'});
  expect(input).toBeDefined();
  tree!.unmount();
});
