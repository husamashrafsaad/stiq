/**
 * ComposerScreen publish-overlay durability (problems #5/#7 — "stuck on Posting to the community").
 *
 * doPublish gates the "Posted" recap on the ACTUAL onSubmit result (not a fixed timer) so it never
 * lies about success/failure. This file proves the three outcomes:
 *  1. onSubmit resolves promptly → the spinner clears to the "Posted" recap.
 *  2. onSubmit REJECTS (token exhausted / offline / limit / key mismatch) → the overlay dismisses to
 *     idle so the feed's durable 'failed' placeholder + Retry (and App.tsx's Alert) stand alone —
 *     never a false "Posted".
 *  3. onSubmit NEVER SETTLES (the real-world bug: an upstream stall — e.g. a blind-token draw over a
 *     stalled Tor circuit, or any other unforeseen hang) → the spinner must NOT hang forever. The hard
 *     PUBLISH_CEILING_MS ceiling fires, closes the composer, and hands off to the feed's own durable
 *     sendStatus indicator instead of blocking the user indefinitely or ever claiming a false "Posted".
 */
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
jest.mock('@react-native-clipboard/clipboard', () => ({setString: jest.fn(), getString: jest.fn(() => Promise.resolve(''))}), {virtual: true});
jest.mock('react-native-webview', () => ({WebView: () => null}), {virtual: true});

const rich: {flushCb?: (md: string) => void} = {};
jest.mock('./RichEditor', () => {
  const React = require('react');
  return {
    RichEditor: React.forwardRef((props: {onChange: (md: string) => void; value: string}, ref: React.Ref<unknown>) => {
      React.useImperativeHandle(ref, () => ({
        cmd() {}, insertLink() {}, paste() {}, focus() {}, insertToken() {},
        requestMarkdown(cb: (md: string) => void) { rich.flushCb = cb; },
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
import {ComposerScreen} from './ComposerScreen';

/** Concatenated text under a node (react-test-renderer). */
function textOf(node: renderer.ReactTestInstance): string {
  return node.findAll(() => true)
    .flatMap(n => (Array.isArray(n.children) ? n.children : []))
    .filter((c): c is string => typeof c === 'string')
    .join('');
}

/** Press the pill/button whose visible label exactly equals `label`. */
function press(tree: renderer.ReactTestRenderer, label: string): void {
  const target = tree.root
    .findAll(n => typeof n.props?.onPress === 'function')
    .find(n => textOf(n).trim() === label);
  if (!target) throw new Error(`no pressable labelled "${label}"`);
  act(() => { target.props.onPress(); });
}

function hasText(tree: renderer.ReactTestRenderer, needle: string): boolean {
  return tree.root.findAll(() => true).some(n =>
    Array.isArray(n.children) && n.children.some(c => typeof c === 'string' && c.includes(needle)),
  );
}

function baseProps(onSubmit: (...args: unknown[]) => void | Promise<unknown>, onClose: jest.Mock) {
  return {
    visible: true,
    onClose,
    onSubmit,
    initialDraft: {id: 'd1', title: '', content: 'hello world', tags: ['art'], label: null, savedAt: 0},
  };
}

/** Drive the composer from step 1 through to a submitted Publish tap. */
function submit(tree: renderer.ReactTestRenderer): void {
  press(tree, 'Next');
  press(tree, 'Publish');
  act(() => { rich.flushCb!('hello world'); });
}

describe('ComposerScreen publish overlay — never lies, never hangs forever', () => {
  it('resolves to the "Posted" recap once onSubmit settles', async () => {
    jest.useFakeTimers();
    try {
      const onClose = jest.fn();
      const onSubmit = jest.fn(() => Promise.resolve());
      let tree!: renderer.ReactTestRenderer;
      act(() => { tree = renderer.create(<ComposerScreen {...baseProps(onSubmit, onClose)} />); });

      submit(tree);
      expect(hasText(tree, 'Posting to the community')).toBe(true);

      // onSubmit already resolved; the floor (POST_DELAY_MS) is the only thing left to elapse.
      await act(async () => { await Promise.resolve(); await Promise.resolve(); jest.advanceTimersByTime(1000); });

      expect(hasText(tree, 'Posted')).toBe(true);
      expect(onClose).not.toHaveBeenCalled();
      act(() => { tree.unmount(); });
    } finally {
      jest.useRealTimers();
    }
  });

  it('dismisses to idle (never a false "Posted") when onSubmit rejects', async () => {
    jest.useFakeTimers();
    try {
      const onClose = jest.fn();
      const onSubmit = jest.fn(() => Promise.reject(new Error('offline')));
      let tree!: renderer.ReactTestRenderer;
      act(() => { tree = renderer.create(<ComposerScreen {...baseProps(onSubmit, onClose)} />); });

      submit(tree);
      expect(hasText(tree, 'Posting to the community')).toBe(true);

      await act(async () => { await Promise.resolve(); await Promise.resolve(); jest.advanceTimersByTime(1000); });

      expect(hasText(tree, 'Posted')).toBe(false);
      expect(hasText(tree, 'Posting to the community')).toBe(false);
      // Rejection dismisses the OVERLAY but leaves the composer itself open (App.tsx's Alert + the
      // feed's durable 'failed' placeholder/Retry stand alone) — it must not also close the editor.
      expect(onClose).not.toHaveBeenCalled();
      act(() => { tree.unmount(); });
    } finally {
      jest.useRealTimers();
    }
  });

  it('never hangs forever: a permanently-unsettled onSubmit hits the hard ceiling and hands off to the feed', async () => {
    jest.useFakeTimers();
    try {
      const onClose = jest.fn();
      // Simulates the real bug: onSubmit's promise NEVER resolves or rejects (an upstream stall).
      const onSubmit = jest.fn(() => new Promise(() => {}));
      let tree!: renderer.ReactTestRenderer;
      act(() => { tree = renderer.create(<ComposerScreen {...baseProps(onSubmit, onClose)} />); });

      submit(tree);
      expect(hasText(tree, 'Posting to the community')).toBe(true);

      // Well past the floor but still short of the ceiling: still spinning, NOT a false "Posted".
      await act(async () => { jest.advanceTimersByTime(5_000); });
      expect(hasText(tree, 'Posting to the community')).toBe(true);
      expect(hasText(tree, 'Posted')).toBe(false);
      expect(onClose).not.toHaveBeenCalled();

      // Past the ceiling: the overlay must be gone (never claims success) and the composer hands off
      // to the feed's durable sendStatus indicator by closing.
      await act(async () => { jest.advanceTimersByTime(20_000); });
      expect(hasText(tree, 'Posted')).toBe(false);
      expect(hasText(tree, 'Posting to the community')).toBe(false);
      expect(onClose).toHaveBeenCalledTimes(1);

      act(() => { tree.unmount(); });
    } finally {
      jest.useRealTimers();
    }
  });
});
