import 'react-native';
import React from 'react';
import {Modal} from 'react-native';
import renderer, {act} from 'react-test-renderer';
import {GuideAndLog} from './GuideAndLog';
import type {ModLogEntry} from '../../moderation/modlog';

/**
 * Regression guard for the Android Modal-presentation bug: the log's detail sheet must stay MOUNTED
 * at all times and be driven by its `visible` prop (false→true), NOT be conditionally mounted with a
 * hardcoded `<Modal visible>`. On Android a `<Modal>` that mounts already-visible frequently fails to
 * present, so tapping a log entry showed nothing. Keeping the Modal mounted + toggling `visible` is
 * the app-wide rule every other sheet follows.
 */

const MOD = 'a'.repeat(64);
const AUTHOR = 'b'.repeat(64);

function entry(): ModLogEntry {
  return {
    key: '1',
    action: 'hide',
    targetType: 'post',
    target: 'target-1',
    targetAuthorPubkey: AUTHOR,
    moderatorPubkey: MOD,
    moderatorNpub: 'npub1mod',
    timestamp: Math.floor(Date.now() / 1000) - 60,
    reason: 'Broke the rules.',
    targetContent: 'The removed post body.',
  };
}

function detailModal(tree: renderer.ReactTestRenderer): renderer.ReactTestInstance {
  // GuideAndLog renders exactly one Modal: the detail sheet. It must always be present.
  const modals = tree.root.findAllByType(Modal);
  expect(modals).toHaveLength(1);
  return modals[0]!;
}

it('detail sheet Modal is always mounted and driven by visible (not conditionally mounted)', () => {
  let tree: renderer.ReactTestRenderer | undefined;
  act(() => {
    tree = renderer.create(
      <GuideAndLog isModerator={false} entries={[entry()]} onOpenLogPost={() => undefined} />,
    );
  });

  // Closed: Modal present but not visible.
  expect(detailModal(tree!).props.visible).toBe(false);

  // Tap the entry card.
  const card = tree!.root.find(
    n =>
      typeof n.props?.accessibilityLabel === 'string' &&
      n.props.accessibilityLabel.includes('Tap to view details'),
  );
  act(() => {
    card.props.onPress();
  });

  // Open: same single Modal, now visible → this false→true transition is what makes Android present it.
  expect(detailModal(tree!).props.visible).toBe(true);

  // The sheet content is rendered.
  const text = tree!.root
    .findAll(n => typeof n.children?.[0] === 'string')
    .map(n => n.children[0] as string)
    .join(' | ');
  expect(text).toContain('REMOVED CONTENT');
  expect(text).toContain('REASON');
});
