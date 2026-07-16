import 'react-native';
import React from 'react';
import {Pressable} from 'react-native';
import renderer, {act} from 'react-test-renderer';
import {GuideAndLog} from './GuideAndLog';
import type {FeaturedRow} from '../../channels/featured';

/**
 * The Log tab's organizer-curated rail: the organizer picks the spaces and their order, each space
 * keeps its owner's name, and a space this member can't reach must not be a dead tap.
 */

function row(over: Partial<FeaturedRow> = {}): FeaturedRow {
  return {ref: 'c1', name: 'General', kind: 'channel', glyph: '📢', reachable: true, seed: 'c1', shape: 'square', ...over};
}

// Flattened rendered text, matching the house helper in NotificationsScreen.test.tsx — walking every
// node rather than findAllByType(Text), which misses RN's nested text internals.
function textOf(tree: renderer.ReactTestRenderer): string {
  return tree.root
    .findAll(() => true)
    .flatMap(n => (Array.isArray(n.children) ? n.children : []))
    .filter((c): c is string => typeof c === 'string')
    .join('|');
}

describe('GuideAndLog — featured rail', () => {
  it('renders nothing when the organizer has featured no spaces', () => {
    let tree!: renderer.ReactTestRenderer;
    act(() => {
      tree = renderer.create(<GuideAndLog isModerator={false} featuredSpaces={[]} />);
    });
    expect(textOf(tree)).not.toContain('FEATURED');
  });

  it("shows each space's name, glyph and the organizer's label chip, in the given order", () => {
    let tree!: renderer.ReactTestRenderer;
    act(() => {
      tree = renderer.create(
        <GuideAndLog
          isModerator={false}
          featuredSpaces={[
            row({ref: 'c1', name: 'General', label: 'Start here'}),
            row({ref: 'g1', name: 'Team', kind: 'group-private', glyph: '🕶️'}),
          ]}
        />,
      );
    });
    const all = textOf(tree);
    expect(all).toContain('FEATURED');
    expect(all).toContain('General');
    expect(all).toContain('Start here');
    expect(all).toContain('Team');
    // Order is the organizer's: General must render before Team.
    expect(all.indexOf('General')).toBeLessThan(all.indexOf('Team'));
  });

  it('routes a channel tap as a channel and a group tap as a group', () => {
    const onOpenFeatured = jest.fn();
    let tree!: renderer.ReactTestRenderer;
    act(() => {
      tree = renderer.create(
        <GuideAndLog
          isModerator={false}
          featuredSpaces={[
            row({ref: 'open-1', name: 'Open', kind: 'open', glyph: '🌐'}),
            row({ref: 'g-1', name: 'Group', kind: 'group-closed', glyph: '🔒'}),
          ]}
          onOpenFeatured={onOpenFeatured}
        />,
      );
    });
    const cards = tree.root
      .findAllByType(Pressable)
      .filter(p => String(p.props.accessibilityLabel ?? '').startsWith('Open '));
    act(() => cards[0]!.props.onPress());
    act(() => cards[1]!.props.onPress());
    // An open community is still a NIP-53 channel; every group variant routes as a group.
    expect(onOpenFeatured).toHaveBeenNthCalledWith(1, 'open-1', 'channel');
    expect(onOpenFeatured).toHaveBeenNthCalledWith(2, 'g-1', 'group');
  });

  it('routes a featured user as a user (opened as a profile)', () => {
    const onOpenFeatured = jest.fn();
    const PK = 'e'.repeat(64);
    let tree!: renderer.ReactTestRenderer;
    act(() => {
      tree = renderer.create(
        <GuideAndLog
          isModerator={false}
          featuredSpaces={[row({ref: PK, name: 'Alice', kind: 'user', glyph: '👤'})]}
          onOpenFeatured={onOpenFeatured}
        />,
      );
    });
    const card = tree.root
      .findAllByType(Pressable)
      .find(p => p.props.accessibilityLabel === 'Open Alice');
    act(() => card!.props.onPress());
    expect(onOpenFeatured).toHaveBeenCalledWith(PK, 'user');
  });

  it('renders an unreachable space but refuses to open it', () => {
    const onOpenFeatured = jest.fn();
    let tree!: renderer.ReactTestRenderer;
    act(() => {
      tree = renderer.create(
        <GuideAndLog
          isModerator={false}
          featuredSpaces={[row({ref: 'g-x', name: 'Organizers', kind: 'group-private', reachable: false})]}
          onOpenFeatured={onOpenFeatured}
        />,
      );
    });
    // The organizer chose to feature it, so it stays visible…
    expect(textOf(tree)).toContain('Organizers');
    // …but a space whose metadata we don't have would dead-end, so the row is inert.
    const card = tree.root
      .findAllByType(Pressable)
      .find(p => p.props.accessibilityLabel === 'Open Organizers');
    expect(card!.props.disabled).toBe(true);
  });
});
