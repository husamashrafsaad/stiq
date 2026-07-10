/**
 * FullMessageEditor "SAVED · TAP TO EMBED" picker — channel-card rows for SPACE embeds.
 *
 * A saved CHANNEL/PRIVATE SPACE embed must render as a channel-card row (label + name, no post
 * snippet) and insert its precomputed `stiq:space:…` token VERBATIM — never a `nostr:nevent…` link,
 * which would silently strip the carried name the request-to-join dialog needs. A plain saved post
 * has no `uri` and keeps inserting via the existing `savedEmbedUri` (nevent) fallback.
 */
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
jest.mock('@react-native-clipboard/clipboard', () => ({setString: jest.fn(), getString: jest.fn(() => Promise.resolve(''))}), {virtual: true});
jest.mock('react-native-webview', () => ({WebView: () => null}), {virtual: true});

const rich: {inserted: string[]} = {inserted: []};
jest.mock('./RichEditor', () => {
  const React = require('react');
  return {
    RichEditor: React.forwardRef((_props: {onChange: (md: string) => void; value: string}, ref: React.Ref<unknown>) => {
      React.useImperativeHandle(ref, () => ({
        cmd() {}, paste() {}, focus() {}, insertLink() {},
        insertToken(t: string) { rich.inserted.push(t); },
        requestMarkdown(cb: (md: string) => void) { cb(''); },
      }));
      return null;
    }),
  };
});
jest.mock('./PictureComposer', () => ({PictureComposer: () => null}));
jest.mock('./VoiceComposer', () => ({VoiceComposer: () => null}));

import 'react-native';
import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {FullMessageEditor, type FullMessageEditorEmbed} from './FullMessageEditor';

function press(tree: renderer.ReactTestRenderer, label: string): void {
  const target = tree.root
    .findAll(n => typeof n.props?.onPress === 'function')
    .find(n => n.findAll(() => true)
      .flatMap(x => (Array.isArray(x.children) ? x.children : []))
      .filter((c): c is string => typeof c === 'string').join('').trim() === label);
  if (!target) throw new Error(`no pressable labelled "${label}"`);
  act(() => { target.props.onPress(); });
}

/**
 * Tap the saved-embed row whose title text matches (there's no test id — match by rendered title).
 * Walks UP from the title Text node to the nearest onPress ancestor, rather than searching down from
 * every onPress node, because the sheet's backdrop Pressable also wraps every row's title text and
 * would otherwise match first (and just close the sheet instead of inserting the embed).
 */
function pressSavedRow(tree: renderer.ReactTestRenderer, title: string): void {
  const textNode = tree.root.findAll(n => (n.type as unknown) === 'Text' && n.props.children === title)[0];
  if (!textNode) throw new Error(`no saved row titled "${title}"`);
  let node: typeof textNode | null = textNode.parent;
  while (node && typeof node.props?.onPress !== 'function') node = node.parent;
  if (!node) throw new Error(`no pressable ancestor for "${title}"`);
  act(() => { node!.props.onPress(); });
}

const spaceEmbed: FullMessageEditorEmbed = {
  id: '30311:' + 'b'.repeat(64) + ':general',
  pubkey: 'b'.repeat(64),
  label: 'CHANNEL',
  title: 'General Chat',
  snippet: '',
  uri: 'stiq:space:eyJraW5kIjozMDMxMX0',
};
const privateSpaceEmbed: FullMessageEditorEmbed = {
  id: '39000:' + 'c'.repeat(64) + ':grp1',
  pubkey: 'c'.repeat(64),
  label: 'PRIVATE SPACE',
  title: 'Inner Circle',
  snippet: '',
  uri: 'stiq:space:eyJraW5kIjozOTAwMH0',
};
const postEmbed: FullMessageEditorEmbed = {
  id: 'e'.repeat(64),
  pubkey: 'd'.repeat(64),
  label: 'REFERENCED POST',
  title: 'Saved post',
  snippet: 'hello world',
};

function renderEditor(savedEmbeds: FullMessageEditorEmbed[]): renderer.ReactTestRenderer {
  let tree!: renderer.ReactTestRenderer;
  act(() => {
    tree = renderer.create(
      <FullMessageEditor
        visible
        onClose={jest.fn()}
        title="Comment"
        value=""
        onChangeDraft={jest.fn()}
        onSubmit={jest.fn()}
        savedEmbeds={savedEmbeds}
      />,
    );
  });
  return tree;
}

describe('FullMessageEditor saved-embed picker — SPACE rows vs post rows', () => {
  beforeEach(() => { rich.inserted.length = 0; });

  it('renders a CHANNEL row (label + name, no snippet) and inserts the stiq:space token verbatim', () => {
    const tree = renderEditor([spaceEmbed]);
    press(tree, 'Saved');
    const text = JSON.stringify(tree.toJSON());
    expect(text).toContain('CHANNEL');
    expect(text).toContain('General Chat');

    pressSavedRow(tree, 'General Chat');
    expect(rich.inserted).toEqual([spaceEmbed.uri]);
    act(() => { tree.unmount(); });
  });

  it('renders a PRIVATE SPACE row and inserts its stiq:space token verbatim', () => {
    const tree = renderEditor([privateSpaceEmbed]);
    press(tree, 'Saved');
    const text = JSON.stringify(tree.toJSON());
    expect(text).toContain('PRIVATE SPACE');
    expect(text).toContain('Inner Circle');

    pressSavedRow(tree, 'Inner Circle');
    expect(rich.inserted).toEqual([privateSpaceEmbed.uri]);
    act(() => { tree.unmount(); });
  });

  it('still inserts a nostr:nevent… link for a plain saved post (no uri on the row)', () => {
    const tree = renderEditor([postEmbed]);
    press(tree, 'Saved');
    pressSavedRow(tree, 'Saved post');
    expect(rich.inserted).toHaveLength(1);
    expect(rich.inserted[0]).toMatch(/^nostr:nevent/);
    act(() => { tree.unmount(); });
  });
});
