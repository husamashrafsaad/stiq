import 'react-native';
import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {ThreadView} from './ThreadView';
import {buildThread} from '../thread';
import {InMemoryEventStore} from '../../nostr/store';
import type {Event} from 'nostr-tools/pure';

function comment(id: string, parentId: string, createdAt: number): Event {
  return {
    id,
    pubkey: 'u',
    created_at: createdAt,
    kind: 1111,
    tags: [['E', 'p1', '', 'a'], ['e', parentId, '', 'a']],
    content: `body-${id}`,
    sig: 's',
  };
}

it('renders a nested thread', () => {
  const store = new InMemoryEventStore();
  store.save(comment('c1', 'p1', 1));
  store.save(comment('c2', 'c1', 2));
  const nodes = buildThread(store, 'p1');

  let tree: renderer.ReactTestRenderer | undefined;
  act(() => {
    tree = renderer.create(<ThreadView nodes={nodes} />);
  });

  const text = JSON.stringify(
    tree!.toJSON(),
    (seen => (_k: string, v: unknown) => {
      if (v && typeof v === 'object') {
        if (seen.has(v)) return undefined;
        seen.add(v);
      }
      return v;
    })(new WeakSet<object>()),
  );
  expect(text).toContain('body-c1');
  expect(text).toContain('body-c2');
  // Root comments with replies start collapsed → the toggle reads "N replies hidden".
  expect(text).toContain('reply hidden');
});
