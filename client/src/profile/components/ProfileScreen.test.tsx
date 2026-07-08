import {Pressable, Text, TextInput} from 'react-native';
import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {ProfileScreen} from './ProfileScreen';
import type {Profile} from '../profile';

/** Serialize the rendered tree to a searchable string (drops circular refs). */
function serialize(tree: renderer.ReactTestRenderer): string {
  return JSON.stringify(
    tree.toJSON(),
    (seen => (_k: string, v: unknown) => {
      if (v && typeof v === 'object') {
        if (seen.has(v)) return undefined;
        seen.add(v);
      }
      return v;
    })(new WeakSet<object>()),
  );
}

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

// ── Fix 3: the header re-derives the shown name from the live identity ─────────────────────────────
it('reflects a live name change when the profile prop refreshes (re-derive on emit / reopen)', () => {
  let tree: renderer.ReactTestRenderer;
  act(() => {
    tree = renderer.create(<ProfileScreen profile={profile} onOpenChannel={() => undefined} />);
  });
  expect(serialize(tree!)).toContain('Ada');

  // The runtime emits a fresh profile for the SAME identity with an updated name — the header must
  // re-derive from it rather than keep the stale captured name.
  act(() => {
    tree!.update(<ProfileScreen profile={{...profile, name: 'Ada Lovelace'}} onOpenChannel={() => undefined} />);
  });
  expect(serialize(tree!)).toContain('Ada Lovelace');
});

it('reflects a just-saved name immediately on the own profile, without waiting for a prop refresh', () => {
  const onSaveName = jest.fn();
  let tree: renderer.ReactTestRenderer;
  act(() => {
    tree = renderer.create(
      <ProfileScreen profile={profile} editable onSaveName={onSaveName} onOpenChannel={() => undefined} />,
    );
  });

  // Enter edit mode via the "Edit profile" button.
  const editBtn = tree!.root
    .findAllByType(Pressable)
    .find(p => p.findAll(n => n.type === Text && n.props.children === 'Edit profile').length > 0)!;
  act(() => { editBtn.props.onPress(); });

  // Type a new name and submit — the Save path whose result previously stayed stale until reopen.
  const input = tree!.root.findByType(TextInput);
  act(() => { input.props.onChangeText('Grace'); });
  act(() => { input.props.onSubmitEditing(); });

  expect(onSaveName).toHaveBeenCalledWith('Grace');
  // The header shows the saved name even though the `profile` prop still says 'Ada' (the parent
  // hasn't re-passed it) — exactly the "stays stale until reopened" symptom this fixes.
  expect(serialize(tree!)).toContain('Grace');
});
