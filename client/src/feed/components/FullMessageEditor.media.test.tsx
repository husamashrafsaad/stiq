/**
 * FullMessageEditor inline-media bridge guard. The shared "Expand to editor" surface (comments,
 * channels, group chat, DMs) must also keep media base64 off the WebView bridge: the editor holds
 * PLACEHOLDERS, while the parent draft (onChangeDraft) and the sent message (onSubmit) carry the real
 * base64. See INLINE_MEDIA_POST_FAILURE.md §0.
 */
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
jest.mock('@react-native-clipboard/clipboard', () => ({setString: jest.fn(), getString: jest.fn(() => Promise.resolve(''))}), {virtual: true});
jest.mock('react-native-webview', () => ({WebView: () => null}), {virtual: true});

const rich: {inserted: string[]; onChange?: (md: string) => void; flushCb?: (md: string) => void; values: string[]} = {
  inserted: [],
  values: [],
};
jest.mock('./RichEditor', () => {
  const React = require('react');
  return {
    RichEditor: React.forwardRef((props: {onChange: (md: string) => void; value: string}, ref: React.Ref<unknown>) => {
      rich.onChange = props.onChange;
      rich.values.push(props.value);
      React.useImperativeHandle(ref, () => ({
        cmd() {}, insertLink() {}, paste() {}, focus() {},
        insertToken(t: string) { rich.inserted.push(t); },
        requestMarkdown(cb: (md: string) => void) { rich.flushCb = cb; },
      }));
      return null;
    }),
  };
});
const media: {onAdd?: (t: string) => void} = {};
jest.mock('./PictureComposer', () => ({
  PictureComposer: (props: {onAdd: (t: string) => void}) => { media.onAdd = props.onAdd; return null; },
}));
jest.mock('./VoiceComposer', () => ({VoiceComposer: () => null}));

import 'react-native';
import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {FullMessageEditor} from './FullMessageEditor';

const BIG = 'A'.repeat(60 * 1024);
const FULL_PIC = `[[pic:16;4;l=art;${BIG}]]`;

function press(tree: renderer.ReactTestRenderer, label: string): void {
  const target = tree.root
    .findAll(n => typeof n.props?.onPress === 'function')
    .find(n => n.findAll(() => true)
      .flatMap(x => (Array.isArray(x.children) ? x.children : []))
      .filter((c): c is string => typeof c === 'string').join('').trim() === label);
  if (!target) throw new Error(`no pressable labelled "${label}"`);
  act(() => { target.props.onPress(); });
}

it('FullMessageEditor inserts media as a placeholder and submits + syncs the FULL token', () => {
  const onSubmit = jest.fn();
  const onChangeDraft = jest.fn();
  let tree!: renderer.ReactTestRenderer;
  act(() => {
    tree = renderer.create(
      <FullMessageEditor
        visible
        onClose={jest.fn()}
        title="Comment"
        value="hi"
        allowVoice
        pictureRules={{allow: true, maxRes: 256, maxColours: 64, maxBytes: 64 * 1024, periodHours: 24, periodBytes: 0} as never}
        onChangeDraft={onChangeDraft}
        onSubmit={onSubmit}
      />,
    );
  });

  // Insert a 60KB picture — the editor gets ONLY a placeholder, never the base64.
  act(() => { media.onAdd!(FULL_PIC); });
  const placeholder = rich.inserted[0]!;
  expect(placeholder).toContain('STIQMEDIAREF');
  expect(placeholder).not.toContain(BIG);

  // The editor reflects the placeholder as a change → the parent draft receives the FULL token back.
  act(() => { rich.onChange!(`hi ${placeholder}`); });
  const draftBody = onChangeDraft.mock.calls.at(-1)![0] as string;
  expect(draftBody).toBe(`hi ${FULL_PIC}`);

  // The value ever handed to the editor is always placeholders (never reassembled base64).
  expect(rich.values.every(v => !v.includes(BIG))).toBe(true);

  // Send → onSubmit gets the reassembled full token.
  press(tree, 'Send');
  act(() => { rich.flushCb!(`hi ${placeholder}`); });
  expect(onSubmit).toHaveBeenCalledTimes(1);
  expect(onSubmit.mock.calls[0][0]).toBe(`hi ${FULL_PIC}`);
  act(() => { tree.unmount(); });
});

it('ingests a draft that ALREADY contains a full token (Expand-to-editor) so base64 never reaches the editor', () => {
  rich.values.length = 0;
  let tree!: renderer.ReactTestRenderer;
  act(() => {
    tree = renderer.create(
      <FullMessageEditor
        visible
        onClose={jest.fn()}
        title="Comment"
        value={`caption ${FULL_PIC}`} // a draft the small composer built with a real base64 token
        pictureRules={{allow: true, maxRes: 256, maxColours: 64, maxBytes: 64 * 1024, periodHours: 24, periodBytes: 0} as never}
        onChangeDraft={jest.fn()}
        onSubmit={jest.fn()}
      />,
    );
  });
  // The value handed to the RichEditor is the ingested (placeholder) form — the 60KB base64 never
  // crosses the bridge, but the chip still renders (placeholder keeps the metadata prefix).
  const editorValue = rich.values.at(-1)!;
  expect(editorValue).not.toContain(BIG);
  expect(editorValue).toContain('STIQMEDIAREF');
  expect(editorValue.startsWith('caption ')).toBe(true);
  act(() => { tree.unmount(); });
});
