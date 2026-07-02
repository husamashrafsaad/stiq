/**
 * DraftsScreen — renders the grouped, filterable drafts list with per-card readiness status
 * (the same rules the composer enforces).
 */
import 'react-native';
import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {DraftsScreen} from './DraftsScreen';
import type {Draft} from '../drafts';
import type {PostRules} from '../postRules';

const RULES: PostRules = {
  note: {min: 0, max: 280, labelRequired: false},
  article: {min: 150, max: 0, labelRequired: true},
  authorNoteMax: 280,
};

const NOOP = {
  onClose: () => undefined,
  onNew: () => undefined,
  onResume: () => undefined,
  onDelete: () => undefined,
  onRestore: () => undefined,
  onDuplicate: () => undefined,
};

function mkDrafts(): Draft[] {
  const now = Date.now();
  return [
    {
      id: 'a',
      title: 'Relay picker finally works',
      content: Array(200).fill('word').join(' '),
      tags: ['relays', 'mobile'],
      label: 'insight',
      savedAt: now - 2 * 3600_000,
    },
    {id: 'b', title: '', content: 'x'.repeat(300), tags: [], savedAt: now - 5 * 3600_000},
    {
      id: 'c',
      title: '',
      content: 'faster load times since the update',
      tags: [],
      savedAt: now - 60_000,
      location: {kind: 'channel', channelId: 'ch1', channelType: 'public', channelName: 'Relays'},
    },
  ];
}

function create(drafts: Draft[]): renderer.ReactTestRenderer {
  let tree: renderer.ReactTestRenderer | undefined;
  act(() => {
    tree = renderer.create(
      <DraftsScreen visible drafts={drafts} postRules={RULES} {...NOOP} />,
    );
  });
  return tree!;
}

/** Press the first pressable whose subtree renders exactly `text`. */
function pressByText(tree: renderer.ReactTestRenderer, text: string): void {
  const hasText = (n: {props: {children?: unknown}}): boolean =>
    n.props.children === text ||
    (Array.isArray(n.props.children) && n.props.children.includes(text));
  const pressable = tree.root
    .findAll(n => typeof n.props.onPress === 'function')
    .find(p => hasText(p) || p.findAll(c => hasText(c)).length > 0);
  expect(pressable).toBeDefined();
  act(() => pressable!.props.onPress());
}

it('renders grouped cards with composer-rule statuses, counts and destinations', () => {
  const tree = create(mkDrafts());
  const json = JSON.stringify(tree.toJSON());

  expect(json).toContain('3 saved'); // total, not the filtered subset
  expect(json).toContain('TODAY');
  expect(json).toContain('Relay picker finally works');
  expect(json).toContain('Ready to publish'); // labelled 200-word article
  expect(json).toContain('20 over the 280 limit'); // 300-char note
  expect(json).toContain('200 words');
  expect(json).toContain('300 chars');
  expect(json).toContain('INSIGHT');
  expect(json).toContain('Relays'); // channel destination chip
});

it('filters to channel drafts while keeping the total count', () => {
  const tree = create(mkDrafts());
  pressByText(tree, 'Channels');
  const json = JSON.stringify(tree.toJSON());
  expect(json).not.toContain('Relay picker finally works');
  expect(json).toContain('faster load times');
  expect(json).toContain('3 saved');
});

it('shows the empty state when the filter yields nothing', () => {
  const tree = create([]);
  const json = JSON.stringify(tree.toJSON());
  expect(json).toContain('No drafts here');
  expect(json).toContain("Drafts you don't publish will wait for you here.");
});
