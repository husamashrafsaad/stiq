// Re-mock with jest.fn so copy-link assertions can inspect the call (see GroupView.test.tsx for
// the same pattern — the default moduleNameMapper stub's setString is a plain no-op function).
jest.mock('@react-native-clipboard/clipboard', () => ({setString: jest.fn(), getString: jest.fn()}), {virtual: true});

import 'react-native';
import React from 'react';
import renderer, {act} from 'react-test-renderer';
import Clipboard from '@react-native-clipboard/clipboard';
import {PostCard} from './PostCard';
import {toFeedItem} from '../feed';
import {buildPost} from '../compose';

it('renders a composed tagged post as a feed card', async () => {
  // Compose a tagged post, then render it the way the feed would.
  const unsigned = buildPost('hello world', ['news', 'local']);
  const item = toFeedItem({
    ...unsigned,
    id: 'post1',
    pubkey: 'a'.repeat(64),
    sig: 's',
  });

  let tree: renderer.ReactTestRenderer | undefined;
  await act(async () => {
    tree = renderer.create(<PostCard item={item} />);
  });

  const text = JSON.stringify(tree!.toJSON());
  expect(text).toContain('hello world');
  // Feed cards render tags as quiet, dot-separated topics (no leading '#').
  expect(text).toContain('news');
  expect(text).toContain('local');
});

it('surfaces the relay rejection reason on a rejected post, with Cancel only (no Retry)', async () => {
  const unsigned = buildPost('rejected body', []);
  const item = toFeedItem({...unsigned, id: 'post2', pubkey: 'a'.repeat(64), sig: 's'});

  let tree: renderer.ReactTestRenderer | undefined;
  await act(async () => {
    tree = renderer.create(
      <PostCard
        item={item}
        status="rejected"
        statusReason="blocked: rejected"
        onRetry={() => {}}
        onCancel={() => {}}
      />,
    );
  });

  const text = JSON.stringify(tree!.toJSON());
  expect(text).toContain('failed'); // shown like a failure…
  expect(text).toContain('blocked: rejected'); // …but no longer opaque — the reason is visible
  // A permanent 'rejected' is terminal: re-sending the same signed event is futile (C3), so no Retry.
  expect(text).not.toContain('Retry');
  expect(text).toContain('Cancel'); // dismiss / stop showing it stays available
});

it('keeps Retry (and Cancel) on a retryable failed post', async () => {
  const unsigned = buildPost('failed body', []);
  const item = toFeedItem({...unsigned, id: 'post3', pubkey: 'a'.repeat(64), sig: 's'});

  let tree: renderer.ReactTestRenderer | undefined;
  await act(async () => {
    tree = renderer.create(
      <PostCard item={item} status="failed" onRetry={() => {}} onCancel={() => {}} />,
    );
  });

  const text = JSON.stringify(tree!.toJSON());
  expect(text).toContain('failed');
  expect(text).toContain('Retry'); // an ambiguous/transient failure may still land on a fresh attempt
  expect(text).toContain('Cancel');
});

it('copies a nostr:-prefixed link from the ⋯ menu (B12)', async () => {
  const unsigned = buildPost('copy me', []);
  const item = toFeedItem({...unsigned, id: 'post4', pubkey: 'a'.repeat(64), sig: 's'});

  let tree: renderer.ReactTestRenderer | undefined;
  await act(async () => {
    tree = renderer.create(<PostCard item={item} />);
  });
  act(() => {
    tree!.root.findAll(n => n.props.accessibilityLabel === 'more')[0]!.props.onPress();
  });
  act(() => {
    // Walk up from the "Copy link" text to the nearest ancestor with a function onPress — that's
    // its row Pressable, not the sheet's own outer dismiss-on-backdrop Pressables further up.
    let node: renderer.ReactTestInstance | null = tree!.root.findAll(n => n.props.children === 'Copy link')[0]!;
    while (node && typeof node.props.onPress !== 'function') node = node.parent;
    node!.props.onPress();
  });
  expect(Clipboard.setString).toHaveBeenCalledWith(expect.stringMatching(/^nostr:/));
  // The identifier itself (item.identifier) is never bare in the clipboard payload.
  expect(Clipboard.setString).toHaveBeenCalledWith(`nostr:${item.identifier.replace(/^nostr:/, '')}`);
  // copyLink schedules a 2s "Copied ✓" reset timer; unmount so it can't fire against a torn-down
  // module registry once this test file is done (a leaked real timer otherwise crashes the runner).
  act(() => { tree!.unmount(); });
});
