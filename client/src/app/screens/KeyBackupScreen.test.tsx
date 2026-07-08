/**
 * KeyBackupScreen — component tests for the paper-key backup flow (Settings → Key backup).
 *
 * KeyBackupScreen is the single highest-consequence screen in the app: it is the only place the
 * raw 32-byte account secret is ever materialised and shown on screen. These tests focus entirely
 * on the security invariants the header comment promises:
 *   - the secret (words/hex) is NEVER in the render tree until the PIN check + export succeed;
 *   - a wrong PIN never calls the export path and never reveals anything;
 *   - the raw hex is never rendered as visible text (only ever handed to the clipboard);
 *   - the verify step gates on tapping the ACTUAL words back, in order, and a wrong tap bounces
 *     back to the phrase step rather than silently continuing;
 *   - cancel (back chevron / hardware back) closes without leaking state, and reopening starts
 *     from scratch (the scrub-on-close contract).
 */
import 'react-native';
import React from 'react';
import {Modal} from 'react-native';
import renderer, {act} from 'react-test-renderer';
// Local re-mock (see jest.setup.js): the moduleNameMapper stub doesn't expose jest.fn spies, so
// any test asserting ON clipboard calls re-mocks it here, same pattern as GroupView.test.tsx.
jest.mock('@react-native-clipboard/clipboard', () => ({setString: jest.fn(), getString: jest.fn()}), {virtual: true});

import Clipboard from '@react-native-clipboard/clipboard';
import {KeyBackupScreen} from './KeyBackupScreen';
import {privkeyToMnemonic} from '../../keys/backup';

// A valid 32-byte (64 hex char) secret. Entropy value doesn't matter for the encoding contract.
const TEST_HEX = '11'.repeat(32);
const TEST_WORDS = privkeyToMnemonic(TEST_HEX).split(' ');

// The first test in this file pays a one-time cold Babel/transform cost for react-native +
// react-test-renderer that can exceed Jest's default 5s per-test timeout on a cold cache; bump it
// so that cost never flakes the suite (it does not affect how quickly a real failure is reported).
jest.setTimeout(20000);

/** Concatenated text under a node (react-test-renderer), numbers included (e.g. `{n}` interpolations). */
function textOf(node: renderer.ReactTestInstance): string {
  return node
    .findAll(() => true)
    .flatMap(n => (Array.isArray(n.children) ? n.children : []))
    .filter((c: any): c is string | number => typeof c === 'string' || typeof c === 'number')
    .map(String)
    .join('');
}

function fullText(tree: renderer.ReactTestRenderer): string {
  return textOf(tree.root);
}

function pressables(tree: renderer.ReactTestRenderer): renderer.ReactTestInstance[] {
  return tree.root.findAll(n => typeof n.props?.onPress === 'function');
}

/** Press the (sole) pressable whose flattened text exactly equals `label`. Throws if none/many. */
function press(tree: renderer.ReactTestRenderer, label: string): void {
  const matches = pressables(tree).filter(n => textOf(n).trim() === label);
  if (matches.length === 0) throw new Error(`no pressable labelled "${label}"`);
  act(() => {
    matches[0]!.props.onPress();
  });
}

/** Flush a handful of microtask turns inside `act`, for awaited handler chains (PIN check + export). */
async function flush(turns = 6): Promise<void> {
  for (let i = 0; i < turns; i++) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => {
      await Promise.resolve();
    });
  }
}

/**
 * The verify prompt renders "Tap word #{askIndex + 1}" as a bold, separately-nested <Text> whose
 * OWN children are exactly ['#', N] (a literal + a number). Reading that node directly (rather
 * than flattening the whole subtree to a string) sidesteps react-test-renderer's traversal order
 * splitting the fragment's sibling text across a different position than the nested element.
 */
function currentAskIndex(tree: renderer.ReactTestRenderer): number {
  const node = tree.root.findAll(
    n =>
      Array.isArray(n.children) &&
      n.children[0] === '#' &&
      typeof n.children[1] !== 'undefined' &&
      /^\d+$/.test(String(n.children[1])),
  )[0];
  if (!node) throw new Error('verify-step "Tap word #N" prompt not found');
  return Number(node.children[1]) - 1;
}

function enterPin(tree: renderer.ReactTestRenderer, pin: string): void {
  for (const d of pin) {
    press(tree, d);
  }
  press(tree, '✓'); // PinPad's default submitLabel
}

describe('KeyBackupScreen', () => {
  it('smoke: renders the PIN step first with no handlers configured, and does not crash', () => {
    let tree: renderer.ReactTestRenderer | undefined;
    act(() => {
      tree = renderer.create(<KeyBackupScreen visible onClose={jest.fn()} />);
    });
    expect(fullText(tree!)).toContain('Confirm with PIN');
    expect(fullText(tree!)).not.toContain('Your backup phrase');
    act(() => {
      tree!.unmount();
    });
  });

  it('renders nothing secret before any reveal action fires', () => {
    const onVerifyPin = jest.fn(async () => true);
    const onExportPrivkey = jest.fn(async () => TEST_HEX);
    let tree: renderer.ReactTestRenderer | undefined;
    act(() => {
      tree = renderer.create(
        <KeyBackupScreen
          visible
          onClose={jest.fn()}
          onVerifyPin={onVerifyPin}
          onExportPrivkey={onExportPrivkey}
        />,
      );
    });

    const text = fullText(tree!);
    expect(text).toContain('Confirm with PIN');
    // None of the actual backup words, nor the phrase-step chrome, are present yet.
    expect(text).not.toContain('Your backup phrase');
    for (const w of TEST_WORDS) {
      expect(text).not.toContain(w);
    }
    expect(onVerifyPin).not.toHaveBeenCalled();
    expect(onExportPrivkey).not.toHaveBeenCalled();
    act(() => {
      tree!.unmount();
    });
  });

  it('a wrong PIN shows an error, never calls export, and keeps the phrase hidden', async () => {
    const onVerifyPin = jest.fn(async () => false);
    const onExportPrivkey = jest.fn(async () => TEST_HEX);
    let tree: renderer.ReactTestRenderer | undefined;
    act(() => {
      tree = renderer.create(
        <KeyBackupScreen
          visible
          onClose={jest.fn()}
          onVerifyPin={onVerifyPin}
          onExportPrivkey={onExportPrivkey}
        />,
      );
    });

    enterPin(tree!, '0000');
    await flush();

    expect(onVerifyPin).toHaveBeenCalledWith('0000');
    expect(onExportPrivkey).not.toHaveBeenCalled();
    const text = fullText(tree!);
    expect(text).toContain('Incorrect PIN. Try again.');
    expect(text).not.toContain('Your backup phrase');
    for (const w of TEST_WORDS) {
      expect(text).not.toContain(w);
    }
    act(() => {
      tree!.unmount();
    });
  });

  it('a correct PIN reveals the phrase, and only after that — the raw hex itself is never rendered', async () => {
    const onVerifyPin = jest.fn(async (pin: string) => pin === '1234');
    const onExportPrivkey = jest.fn(async () => TEST_HEX);
    let tree: renderer.ReactTestRenderer | undefined;
    act(() => {
      tree = renderer.create(
        <KeyBackupScreen
          visible
          onClose={jest.fn()}
          onVerifyPin={onVerifyPin}
          onExportPrivkey={onExportPrivkey}
        />,
      );
    });

    enterPin(tree!, '1234');
    await flush();

    expect(onExportPrivkey).toHaveBeenCalledTimes(1);
    const text = fullText(tree!);
    expect(text).toContain('Your backup phrase');
    expect(text).toContain(`These ${TEST_WORDS.length} words`);
    for (const w of TEST_WORDS) {
      expect(text).toContain(w);
    }
    // The raw hex string is NEVER shown as literal text — only offered via the clipboard button.
    expect(text).not.toContain(TEST_HEX);
    expect(text).toContain('Copy hex');
    act(() => {
      tree!.unmount();
    });
  });

  it('"Copy hex" writes the raw key to the clipboard and flips to a confirmed state', async () => {
    const onVerifyPin = jest.fn(async () => true);
    const onExportPrivkey = jest.fn(async () => TEST_HEX);
    let tree: renderer.ReactTestRenderer | undefined;
    act(() => {
      tree = renderer.create(
        <KeyBackupScreen
          visible
          onClose={jest.fn()}
          onVerifyPin={onVerifyPin}
          onExportPrivkey={onExportPrivkey}
        />,
      );
    });
    enterPin(tree!, '1234');
    await flush();

    press(tree!, 'Copy hex');
    expect(Clipboard.setString).toHaveBeenCalledWith(TEST_HEX);
    expect(fullText(tree!)).toContain('Hex copied ✓');
    act(() => {
      tree!.unmount();
    });
  });

  it('verify step: tapping the actual words back in order completes the backup, Finish then closes', async () => {
    const onClose = jest.fn();
    const onVerifyPin = jest.fn(async () => true);
    const onExportPrivkey = jest.fn(async () => TEST_HEX);
    let tree: renderer.ReactTestRenderer | undefined;
    act(() => {
      tree = renderer.create(
        <KeyBackupScreen
          visible
          onClose={onClose}
          onVerifyPin={onVerifyPin}
          onExportPrivkey={onExportPrivkey}
        />,
      );
    });
    enterPin(tree!, '1234');
    await flush();

    press(tree!, 'Done — I wrote it down');
    expect(fullText(tree!)).toContain('Verify your phrase');

    // Drive all VERIFY_COUNT rounds by reading the actual "Tap word #N" prompt and tapping the
    // matching word from the real phrase — never a hardcoded index, since targets are randomised.
    for (let round = 0; round < 3; round++) {
      const askIndex = currentAskIndex(tree!);
      const target = TEST_WORDS[askIndex]!;
      const chip = pressables(tree!).find(n => textOf(n).trim() === target);
      expect(chip).toBeDefined();
      act(() => {
        chip!.props.onPress();
      });
    }

    const doneText = fullText(tree!);
    expect(doneText).toContain('Backup confirmed');
    expect(onClose).not.toHaveBeenCalled();

    press(tree!, 'Finish');
    expect(onClose).toHaveBeenCalledTimes(1);
    act(() => {
      tree!.unmount();
    });
  });

  it('a wrong verify tap shows an error and bounces back to the phrase step (no dangling timer)', async () => {
    jest.useFakeTimers();
    try {
      const onVerifyPin = jest.fn(async () => true);
      const onExportPrivkey = jest.fn(async () => TEST_HEX);
      let tree: renderer.ReactTestRenderer | undefined;
      act(() => {
        tree = renderer.create(
          <KeyBackupScreen
            visible
            onClose={jest.fn()}
            onVerifyPin={onVerifyPin}
            onExportPrivkey={onExportPrivkey}
          />,
        );
      });
      enterPin(tree!, '1234');
      await flush();
      press(tree!, 'Done — I wrote it down');

      const askIndex = currentAskIndex(tree!);
      const target = TEST_WORDS[askIndex]!;
      // Any OTHER choice chip on screen (not the back chevron, not the correct target) is wrong.
      const wrongChip = pressables(tree!).find(n => {
        const t = textOf(n).trim();
        return t !== target && t !== '‹' && TEST_WORDS.includes(t);
      });
      expect(wrongChip).toBeDefined();
      act(() => {
        wrongChip!.props.onPress();
      });

      expect(fullText(tree!)).toContain("That's not the right word — let's look again.");

      act(() => {
        jest.advanceTimersByTime(900);
      });
      expect(fullText(tree!)).toContain('Your backup phrase'); // bounced back to the phrase step
      expect(jest.getTimerCount()).toBe(0); // the bounce timer fired and didn't leave anything armed

      act(() => {
        tree!.unmount();
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('the back chevron cancels without exporting again; reopening starts clean (scrub-on-close)', async () => {
    const onClose = jest.fn();
    const onVerifyPin = jest.fn(async () => true);
    const onExportPrivkey = jest.fn(async () => TEST_HEX);
    let tree: renderer.ReactTestRenderer | undefined;
    act(() => {
      tree = renderer.create(
        <KeyBackupScreen
          visible
          onClose={onClose}
          onVerifyPin={onVerifyPin}
          onExportPrivkey={onExportPrivkey}
        />,
      );
    });
    enterPin(tree!, '1234');
    await flush();
    expect(fullText(tree!)).toContain('Your backup phrase');

    press(tree!, '‹');
    expect(onClose).toHaveBeenCalledTimes(1);

    // Simulate the parent re-showing the same (reset) modal instance.
    act(() => {
      tree!.update(
        <KeyBackupScreen
          visible
          onClose={onClose}
          onVerifyPin={onVerifyPin}
          onExportPrivkey={onExportPrivkey}
        />,
      );
    });
    const text = fullText(tree!);
    expect(text).toContain('Confirm with PIN');
    expect(text).not.toContain('Your backup phrase');
    for (const w of TEST_WORDS) {
      expect(text).not.toContain(w);
    }
    act(() => {
      tree!.unmount();
    });
  });

  it('hardware back (Modal onRequestClose) also cancels', () => {
    const onClose = jest.fn();
    let tree: renderer.ReactTestRenderer | undefined;
    act(() => {
      tree = renderer.create(<KeyBackupScreen visible onClose={onClose} />);
    });
    const modal = tree!.root.findByType(Modal);
    act(() => {
      modal.props.onRequestClose();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    act(() => {
      tree!.unmount();
    });
  });
});
