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
