/**
 * SubScreen entrance contract (flicker fix, 2026-07-22 follow-up round).
 *
 * THE BUG (user, verbatim): "when clicking on a channel or a user profile in the updates tab …
 * the screen for a moment flickers to another screen, then opens the targeted screen".
 *
 * The mechanism was the entrance starting at opacity 0: whatever sat beneath the overlay — the
 * target tab's bare list on a cross-tab deep link, or the underlay reflowing as the header/dock
 * unmount — showed through for the whole fade. The contract pinned here is therefore about what
 * the entrance is NOT allowed to do: it must never animate opacity (the overlay is opaque from
 * its first frame), and the overlay style itself must be an opaque, full-cover layer. Motion
 * comes from the translateY slide alone.
 */
import 'react-native';
import React from 'react';
import {StyleSheet, Text} from 'react-native';
import renderer, {act} from 'react-test-renderer';
import {SubScreen, subScreenEntering} from './SubScreen';

describe('subScreenEntering — opaque from the first frame', () => {
  // The worklet is a plain function under jest — call it and inspect the animation plan directly.
  const plan = (subScreenEntering as unknown as () => {
    initialValues: Record<string, unknown>;
    animations: Record<string, unknown>;
  })();

  it('never starts transparent: no opacity in the initial values', () => {
    expect(Object.keys(plan.initialValues)).not.toContain('opacity');
  });

  it('never animates opacity — motion is the slide alone', () => {
    expect(Object.keys(plan.animations)).not.toContain('opacity');
    expect(Object.keys(plan.animations)).toEqual(['transform']);
  });

  it('slides in from a small offset (cover-from-frame-one, not a reveal)', () => {
    const transform = plan.initialValues.transform as Array<Record<string, number>>;
    expect(transform).toEqual([{translateY: 12}]);
  });
});

describe('SubScreen — overlay geometry', () => {
  it('renders children inside an absolute, full-cover, OPAQUE layer above the tab bodies', () => {
    let tree!: renderer.ReactTestRenderer;
    act(() => {
      tree = renderer.create(
        <SubScreen>
          <Text>drill-in body</Text>
        </SubScreen>,
      );
    });

    const host = tree.root.findAll(
      n => typeof n.type === 'string' && n.props.style !== undefined,
    )[0]!;
    const flat = StyleSheet.flatten(host.props.style) as Record<string, unknown>;
    expect(flat.position).toBe('absolute');
    expect([flat.top, flat.left, flat.right, flat.bottom]).toEqual([0, 0, 0, 0]);
    // Opaque background is load-bearing: it is what hides the underlay from frame one now that
    // the entrance no longer fades.
    expect(typeof flat.backgroundColor).toBe('string');
    expect(flat.opacity).toBeUndefined();
    expect(flat.zIndex).toBe(10);
  });
});
