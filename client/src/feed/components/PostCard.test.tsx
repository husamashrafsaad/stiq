import 'react-native';
import React from 'react';
import renderer, {act} from 'react-test-renderer';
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
