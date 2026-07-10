/**
 * PasswordsScreen — PIN-unlock integration (bug #1):
 *   - the pad auto-submits once the (fixed, 4-digit) vault PIN length is reached;
 *   - a double-tap/ghost-press on the checkmark calls unlockWithPin only ONCE, via the same
 *     useSubmitGuard as LockScreen — this screen's submitPin had NO re-entrancy guard at all
 *     before this fix.
 */
import 'react-native';
import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {Pressable} from 'react-native';
import {PasswordsScreen} from './PasswordsScreen';
import {setVaultServices} from '../../vault/vaultService';
import type {VaultMeta} from '../../vault/credentialVault';
import type {UnlockResult} from '../../vault/vaultSession';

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

/** A minimal fake VaultSession — just enough surface for PasswordsScreen's locked-state paths. */
function fakeSession(unlockWithPin: (pin: string) => Promise<UnlockResult>) {
  return {
    isUnlocked: () => false,
    list: (): VaultMeta[] => [],
    unlockWithPin,
    unlockWithBiometric: async () => 'unavailable' as const,
    refresh: async () => {},
  };
}

describe('PasswordsScreen', () => {
  afterEach(() => {
    setVaultServices(null);
  });

  it('auto-submits once 4 digits are entered, without tapping the checkmark', async () => {
    const unlockWithPin = jest.fn(async (): Promise<UnlockResult> => 'unlocked');
    setVaultServices({vault: {} as any, session: fakeSession(unlockWithPin) as any});

    let tree: renderer.ReactTestRenderer | undefined;
    act(() => {
      tree = renderer.create(<PasswordsScreen visible onClose={jest.fn()} />);
    });

    jest.useFakeTimers();
    for (const d of '1234') press(tree!, d);
    act(() => {
      jest.runAllTimers();
    });
    jest.useRealTimers();
    await flush();

    expect(unlockWithPin).toHaveBeenCalledTimes(1);
    expect(unlockWithPin).toHaveBeenCalledWith('1234');

    act(() => {
      tree!.unmount();
    });
  });

  it('a wrong PIN shows an error', async () => {
    const unlockWithPin = jest.fn(async (): Promise<UnlockResult> => 'rejected');
    setVaultServices({vault: {} as any, session: fakeSession(unlockWithPin) as any});

    let tree: renderer.ReactTestRenderer | undefined;
    act(() => {
      tree = renderer.create(<PasswordsScreen visible onClose={jest.fn()} />);
    });

    jest.useFakeTimers();
    for (const d of '0000') press(tree!, d);
    act(() => {
      jest.runAllTimers();
    });
    jest.useRealTimers();
    await flush();

    expect(textOf(tree!.root)).toContain('Incorrect PIN');

    act(() => {
      tree!.unmount();
    });
  });

  it('a double-tap on the checkmark calls unlockWithPin only once (re-entrancy guard)', async () => {
    jest.useFakeTimers();
    let resolveOutcome: (r: UnlockResult) => void = () => {};
    const unlockWithPin = jest.fn(
      () =>
        new Promise<UnlockResult>(resolve => {
          resolveOutcome = resolve;
        }),
    );
    setVaultServices({vault: {} as any, session: fakeSession(unlockWithPin) as any});

    let tree: renderer.ReactTestRenderer | undefined;
    act(() => {
      tree = renderer.create(<PasswordsScreen visible onClose={jest.fn()} />);
    });

    for (const d of '1234') press(tree!, d);
    const check = keyLabelled(tree!, '✓');
    act(() => {
      check.props.onPress();
      check.props.onPress();
    });

    resolveOutcome('unlocked');
    await flush();
    act(() => {
      jest.runAllTimers();
    });
    jest.useRealTimers();

    expect(unlockWithPin).toHaveBeenCalledTimes(1);

    act(() => {
      tree!.unmount();
    });
  });
});
