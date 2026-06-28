import 'react-native';
import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {ProfileScreen} from './ProfileScreen';
import type {Profile} from '../profile';

const profile: Profile = {
  pubkey: 'a'.repeat(64),
  npub: 'npub1example',
  name: 'Ada',
  about: 'builder',
  channels: [{id: 'c1', name: 'Ada News'}],
  posts: [],
  ideaCount: 0,
};

it('renders a profile with its channels', () => {
  let tree: renderer.ReactTestRenderer | undefined;
  act(() => {
    tree = renderer.create(<ProfileScreen profile={profile} onOpenChannel={() => undefined} />);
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
  expect(text).toContain('Ada');
  expect(text).toContain('Ada News');
});
