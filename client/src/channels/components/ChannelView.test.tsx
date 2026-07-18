import 'react-native';
import React from 'react';
import {TextInput} from 'react-native';
import renderer, {act} from 'react-test-renderer';
import {ChannelView} from './ChannelView';
import * as displayName from '../../profile/displayName';
import {saveChannelEmbed, removeEmbed} from '../savedEmbeds';
import type {Event} from 'nostr-tools/pure';

const channel = {id: 'c1', owner: 'a'.repeat(64), name: 'Dispatch', about: 'updates'};
const messages: Event[] = [
  {id: 'm1', pubkey: 'a'.repeat(64), created_at: 1, kind: 42, tags: [], content: 'first broadcast', sig: 's'},
  {id: 'm2', pubkey: 'a'.repeat(64), created_at: 2, kind: 42, tags: [], content: 'second broadcast', sig: 's'},
];

it('renders channel header, messages, and the owner composer', () => {
  const sent: string[] = [];
  let tree: renderer.ReactTestRenderer | undefined;
  act(() => {
    tree = renderer.create(
      <ChannelView channel={channel} messages={messages} isOwner onBroadcast={t => { sent.push(t); }} />,
    );
  });

  const text = JSON.stringify(tree!.toJSON());
  expect(text).toContain('Dispatch');
  expect(text).toContain('first broadcast');

  const broadcast = tree!.root.findAll(n => n.props.accessibilityLabel === 'broadcast')[0]!;
  expect(broadcast).toBeDefined(); // owner sees the composer
});

it('isolates composer keystrokes — typing a broadcast does NOT re-render the memoized cards', () => {
  // decodeNameHeader runs once per broadcast card body on render. renderItem is stabilized with
  // useCallback (draft is NOT a dep), so a keystroke must not churn the React.memo'd BroadcastCards.
  const spy = jest.spyOn(displayName, 'decodeNameHeader');
  let tree: renderer.ReactTestRenderer | undefined;
  act(() => {
    tree = renderer.create(
      <ChannelView channel={channel} messages={messages} isOwner onBroadcast={() => undefined} />,
    );
  });
  const baseline = spy.mock.calls.length;
  expect(baseline).toBeGreaterThan(0); // the two cards decoded their bodies on mount

  const input = tree!.root
    .findAllByType(TextInput)
    .find(i => i.props.placeholder === 'Broadcast a message…');
  expect(input).toBeDefined();
  act(() => { input!.props.onChangeText('h'); });
  act(() => { input!.props.onChangeText('hi'); });

  // No card re-decoded → the visible BroadcastCards did not re-render on the keystrokes.
  expect(spy.mock.calls.length).toBe(baseline);
  spy.mockRestore();
});

it('shows the relay rejection reason under the failed pill when sendReasons is provided', () => {
  let tree: renderer.ReactTestRenderer | undefined;
  act(() => {
    tree = renderer.create(
      <ChannelView
        channel={channel}
        messages={messages}
        isOwner
        onBroadcast={() => undefined}
        sendStatus={new Map([['m1', 'failed']])}
        sendReasons={new Map([['m1', 'blocked: rejected']])}
      />,
    );
  });
  const text = JSON.stringify(tree!.toJSON());
  expect(text).toContain('failed');
  expect(text).toContain('blocked: rejected');
});

describe('onLoadOlder pagination hook (B3)', () => {
  function findFeedList(tree: renderer.ReactTestRenderer) {
    return tree.root.findAll(n => typeof n.props.onEndReached === 'function' && Array.isArray(n.props.data))[0]!;
  }

  it('fires onLoadOlder when the list reaches its end', () => {
    const onLoadOlder = jest.fn();
    let tree: renderer.ReactTestRenderer | undefined;
    act(() => {
      tree = renderer.create(
        <ChannelView channel={channel} messages={messages} isOwner onBroadcast={() => undefined} onLoadOlder={onLoadOlder} />,
      );
    });
    act(() => { findFeedList(tree!).props.onEndReached(); });
    expect(onLoadOlder).toHaveBeenCalledTimes(1);
  });

  it('does not refire for the same message set within the debounce window', () => {
    const onLoadOlder = jest.fn();
    let tree: renderer.ReactTestRenderer | undefined;
    act(() => {
      tree = renderer.create(
        <ChannelView channel={channel} messages={messages} isOwner onBroadcast={() => undefined} onLoadOlder={onLoadOlder} />,
      );
    });
    act(() => { findFeedList(tree!).props.onEndReached(); });
    act(() => { findFeedList(tree!).props.onEndReached(); });
    expect(onLoadOlder).toHaveBeenCalledTimes(1);
  });

  it('is allowed to refire once the message count has grown (a page landed)', () => {
    const onLoadOlder = jest.fn();
    let tree: renderer.ReactTestRenderer | undefined;
    act(() => {
      tree = renderer.create(
        <ChannelView channel={channel} messages={messages} isOwner onBroadcast={() => undefined} onLoadOlder={onLoadOlder} />,
      );
    });
    act(() => { findFeedList(tree!).props.onEndReached(); });
    expect(onLoadOlder).toHaveBeenCalledTimes(1);
    const grown = [
      {id: 'm0', pubkey: 'a'.repeat(64), created_at: 0, kind: 42, tags: [], content: 'older broadcast', sig: 's'} as Event,
      ...messages,
    ];
    act(() => {
      tree!.update(
        <ChannelView channel={channel} messages={grown} isOwner onBroadcast={() => undefined} onLoadOlder={onLoadOlder} />,
      );
    });
    act(() => { findFeedList(tree!).props.onEndReached(); });
    expect(onLoadOlder).toHaveBeenCalledTimes(2);
  });
});

// CHUNK 5: a saved SPACE embed (channel/private group) must show up in the composer's "SAVED · TAP
// TO EMBED" picker as a channel-card row (label + name, no post snippet) and insert the stiq:space:…
// token verbatim — never an nostr:nevent… link, which would silently drop the carried name.
describe('saved CHANNEL embed picker (stiq:space token, not nevent)', () => {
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

  afterEach(async () => {
    await removeEmbed(`30311:${'f'.repeat(64)}:general`);
  });

  it('renders a CHANNEL row and appends the stiq:space token (not nevent) to the draft', async () => {
    const owner = 'f'.repeat(64);
    await saveChannelEmbed({id: `30311:${owner}:general`, owner, name: 'General Chat'}, 1);

    let tree: renderer.ReactTestRenderer | undefined;
    await act(async () => {
      tree = renderer.create(
        <ChannelView channel={channel} messages={messages} isOwner onBroadcast={() => undefined} />,
      );
    });

    // `+` → "Embed a post" opens ChannelView's own SAVED · TAP TO EMBED sheet.
    act(() => { tree!.root.findAll(n => n.props.accessibilityLabel === 'composer-add')[0]!.props.onPress(); });
    act(() => { tree!.root.findAll(n => n.props.accessibilityLabel === 'composer-add-Embed a post')[0]!.props.onPress(); });

    const text = JSON.stringify(tree!.toJSON());
    expect(text).toContain('CHANNEL');
    expect(text).toContain('General Chat');

    pressRow(tree!, 'General Chat');

    const input = tree!.root.findAllByType(TextInput).find(i => i.props.placeholder === 'Broadcast a message…');
    const value = input!.props.value as string;
    expect(value.startsWith('stiq:space:')).toBe(true);
    expect(value).not.toContain('nevent');
  });
});
