/**
 * PinPad — clamp + auto-submit behavior (bug #1: a stray extra tap past the enrolled PIN's
 * length silently corrupted the entry, guaranteeing a mismatch and burning a lockout attempt).
 *
 * These tests cover:
 *   - no `expectedLength`: input clamps at `minLength` (the safe default), not an unrelated max.
 *   - `expectedLength` set: input clamps at that exact length AND auto-submits once reached.
 *   - a backspace that races the auto-submit delay cancels it (no submit of a stale entry).
 *   - the checkmark still works as an explicit, manual submit path.
 */
import 'react-native';
import React from 'react';
import {Pressable} from 'react-native';
import renderer, {act} from 'react-test-renderer';
import {PinPad} from './PinPad';

/** Every key Pressable, regardless of enabled/disabled (a disabled key's onPress is undefined). */
function allKeys(tree: renderer.ReactTestRenderer): renderer.ReactTestInstance[] {
  return tree.root.findAllByType(Pressable);
}

function pressables(tree: renderer.ReactTestRenderer): renderer.ReactTestInstance[] {
  return tree.root.findAll(n => typeof n.props?.onPress === 'function');
}

function textOf(node: renderer.ReactTestInstance): string {
  return node
    .findAll(() => true)
    .flatMap(n => (Array.isArray(n.children) ? n.children : []))
    .filter((c: any): c is string | number => typeof c === 'string' || typeof c === 'number')
    .map(String)
    .join('');
}

/** Press the (sole) pressable whose flattened text exactly equals `label`. Throws if none/many. */
function press(tree: renderer.ReactTestRenderer, label: string): void {
  const matches = pressables(tree).filter(n => textOf(n).trim() === label);
  if (matches.length === 0) throw new Error(`no pressable labelled "${label}"`);
  act(() => {
    matches[0]!.props.onPress();
  });
}

function typeDigits(tree: renderer.ReactTestRenderer, digits: string): void {
  for (const d of digits) press(tree, d);
}

describe('PinPad', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('without expectedLength: clamps input at minLength, not an unrelated max', () => {
    const onChange = jest.fn();
    let tree: renderer.ReactTestRenderer | undefined;
    act(() => {
      tree = renderer.create(
        <PinPad title="" minLength={4} onSubmit={jest.fn()} onChange={onChange} />,
      );
    });

    typeDigits(tree!, '12345'); // one more digit than minLength

    // Every onChange call is capped at 4 chars — the 5th digit was rejected outright.
    for (const call of onChange.mock.calls) {
      expect((call[0] as string).length).toBeLessThanOrEqual(4);
    }
    expect(onChange).toHaveBeenLastCalledWith('1234');

    act(() => {
      tree!.unmount();
    });
  });

  it('with expectedLength: clamps at that exact length and does not overflow', () => {
    const onChange = jest.fn();
    let tree: renderer.ReactTestRenderer | undefined;
    act(() => {
      tree = renderer.create(
        <PinPad
          title=""
          expectedLength={4}
          onSubmit={jest.fn()}
          onChange={onChange}
        />,
      );
    });

    typeDigits(tree!, '99999'); // 5 taps against a 4-digit expected length

    for (const call of onChange.mock.calls) {
      expect((call[0] as string).length).toBeLessThanOrEqual(4);
    }

    act(() => {
      tree!.unmount();
    });
  });

  it('with expectedLength: auto-submits once the exact length is reached, then clears', () => {
    jest.useFakeTimers();
    const onSubmit = jest.fn();
    let tree: renderer.ReactTestRenderer | undefined;
    act(() => {
      tree = renderer.create(
        <PinPad title="" expectedLength={4} onSubmit={onSubmit} />,
      );
    });

    typeDigits(tree!, '1234');
    expect(onSubmit).not.toHaveBeenCalled(); // not yet — the flash delay hasn't elapsed

    act(() => {
      jest.runAllTimers();
    });

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith('1234');
    expect(jest.getTimerCount()).toBe(0); // no dangling timer left armed

    act(() => {
      tree!.unmount();
    });
  });

  it('a backspace that races the auto-submit delay cancels it', () => {
    jest.useFakeTimers();
    const onSubmit = jest.fn();
    let tree: renderer.ReactTestRenderer | undefined;
    act(() => {
      tree = renderer.create(
        <PinPad title="" expectedLength={4} onSubmit={onSubmit} />,
      );
    });

    typeDigits(tree!, '1234');
    press(tree!, '⌫'); // backspace before the flash delay elapses

    act(() => {
      jest.runAllTimers();
    });

    expect(onSubmit).not.toHaveBeenCalled();

    act(() => {
      tree!.unmount();
    });
  });

  it('the checkmark still works as an explicit manual submit', () => {
    const onSubmit = jest.fn();
    let tree: renderer.ReactTestRenderer | undefined;
    act(() => {
      tree = renderer.create(<PinPad title="" minLength={4} onSubmit={onSubmit} />);
    });

    typeDigits(tree!, '4321');
    press(tree!, '✓');

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith('4321');

    act(() => {
      tree!.unmount();
    });
  });

  it('the checkmark is disabled (inert) below minLength digits', () => {
    const onSubmit = jest.fn();
    let tree: renderer.ReactTestRenderer | undefined;
    act(() => {
      tree = renderer.create(<PinPad title="" minLength={4} onSubmit={onSubmit} />);
    });

    typeDigits(tree!, '12');
    // Key disables by nulling onPress rather than a `disabled` prop — a tap must be a no-op.
    const check = allKeys(tree!).find(n => textOf(n).trim() === '✓');
    expect(check?.props.onPress).toBeUndefined();
    expect(onSubmit).not.toHaveBeenCalled();

    act(() => {
      tree!.unmount();
    });
  });
});
