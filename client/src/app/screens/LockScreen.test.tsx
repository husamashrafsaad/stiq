/**
 * LockScreen — PIN entry integration (bug #1):
 *   - the pad auto-submits once the enrolled 4-digit PIN length is reached (no checkmark needed);
 *   - a rejected PIN shows the generic error (never distinguishing duress);
 *   - a double-tap/ghost-press on the checkmark calls onSubmitPin only ONCE, via useSubmitGuard —
 *     the stale-closure `if (busy) return; setBusy(true)` race this replaces could double-submit
 *     one wrong PIN, burning two lockout attempts for a single typo.
 */
import 'react-native';
import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {Pressable} from 'react-native';
import {LockScreen} from './LockScreen';
import type {UnlockOutcome} from '../../lock/controller';

function allKeys(tree: renderer.ReactTestRenderer): renderer.ReactTestInstance[] {
  return tree.root.findAllByType(Pressable);
}

function textOf(node: renderer.ReactTestInstance): string {
  return node
    .findAll(() => true)
    .flatMap(n => (Array.isArray(n.children) ? n.children : []))
    .filter((c: any): c is string | number => typeof c === 'string' || typeof c === 'number')
    .map(String)
    .join('');
}

function keyLabelled(tree: renderer.ReactTestRenderer, label: string): renderer.ReactTestInstance {
  const match = allKeys(tree).find(n => textOf(n).trim() === label);
  if (!match) throw new Error(`no key labelled "${label}"`);
  return match;
}

function press(tree: renderer.ReactTestRenderer, label: string): void {
  act(() => {
    keyLabelled(tree, label).props.onPress();
  });
}

async function flush(turns = 6): Promise<void> {
  for (let i = 0; i < turns; i++) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => {
      await Promise.resolve();
    });
  }
}

describe('LockScreen', () => {
  it('auto-submits once 4 digits are entered, without tapping the checkmark', async () => {
    const onSubmitPin = jest.fn(async (): Promise<UnlockOutcome> => 'unlocked');
    let tree: renderer.ReactTestRenderer | undefined;
    act(() => {
      tree = renderer.create(<LockScreen onSubmitPin={onSubmitPin} />);
    });

    jest.useFakeTimers();
    for (const d of '1234') press(tree!, d);
    act(() => {
      jest.runAllTimers();
    });
    jest.useRealTimers();
    await flush();

    expect(onSubmitPin).toHaveBeenCalledTimes(1);
    expect(onSubmitPin).toHaveBeenCalledWith('1234');

    act(() => {
      tree!.unmount();
    });
  });

  it('a rejected PIN shows a generic error (never distinguishes duress)', async () => {
    const onSubmitPin = jest.fn(async (): Promise<UnlockOutcome> => 'rejected');
    let tree: renderer.ReactTestRenderer | undefined;
    act(() => {
      tree = renderer.create(<LockScreen onSubmitPin={onSubmitPin} />);
    });

    jest.useFakeTimers();
    for (const d of '0000') press(tree!, d);
    act(() => {
      jest.runAllTimers();
    });
    jest.useRealTimers();
    await flush();

    expect(textOf(tree!.root)).toContain('Incorrect PIN. Try again.');

    act(() => {
      tree!.unmount();
    });
  });

  it('a double-tap on the checkmark (racing before `busy` re-renders) calls onSubmitPin only once', async () => {
    jest.useFakeTimers();
    let resolveOutcome: (o: UnlockOutcome) => void = () => {};
    const onSubmitPin = jest.fn(
      () =>
        new Promise<UnlockOutcome>(resolve => {
          resolveOutcome = resolve;
        }),
    );
    let tree: renderer.ReactTestRenderer | undefined;
    act(() => {
      tree = renderer.create(<LockScreen onSubmitPin={onSubmitPin} />);
    });

    // Typing the 4th digit also arms PinPad's own auto-submit timer (expectedLength=4); fake
    // timers hold it off so it can't interfere with the race we're deliberately forcing below.
    for (const d of '1234') press(tree!, d);
    const check = keyLabelled(tree!, '✓');
    // Fire the checkmark's onPress TWICE in the same synchronous tick — the same race a
    // double-tap/ghost-press produces, since `busy` (LockScreen's own state) hasn't had a chance
    // to re-render as true yet.
    act(() => {
      check.props.onPress();
      check.props.onPress();
    });

    resolveOutcome('unlocked');
    await flush();
    act(() => {
      jest.runAllTimers(); // flush PinPad's now-stale auto-submit timer (pin already cleared)
    });
    jest.useRealTimers();

    expect(onSubmitPin).toHaveBeenCalledTimes(1);

    act(() => {
      tree!.unmount();
    });
  });
});
