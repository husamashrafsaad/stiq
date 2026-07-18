/**
 * BottomDock — the floating Feed/Channels/Log nav dock that replaced the top tab bar.
 *
 * What these pin:
 *  - it renders exactly the items it's given, as pressable text labels (tests elsewhere press nav by
 *    that text, so the label must stay a Text's string child);
 *  - exactly the active item reports `accessibilityState.selected` — the single-active invariant;
 *  - tapping an item fires that item's onPress (the handler MainScreen threads `setTab` through).
 */
import 'react-native';
import React from 'react';
import {Pressable, Text} from 'react-native';
import renderer, {act} from 'react-test-renderer';
import {BottomDock, type DockItem} from './BottomDock';

function render(el: React.ReactElement): renderer.ReactTestRenderer {
  let tree: renderer.ReactTestRenderer | undefined;
  act(() => {
    tree = renderer.create(el);
  });
  return tree!;
}

const items = (active: string, onPress: Record<string, () => void> = {}): DockItem[] =>
  (['feed', 'channels', 'log'] as const).map(key => ({
    key,
    label: key === 'feed' ? 'Feed' : key === 'channels' ? 'Channels' : 'Log',
    active: key === active,
    onPress: onPress[key] ?? (() => {}),
  }));

test('renders each item as a text label', () => {
  const tree = render(<BottomDock items={items('feed')} />);
  const labels = tree.root
    .findAllByType(Text)
    .map(n => n.props.children)
    .filter((c): c is string => typeof c === 'string');
  expect(labels).toEqual(['Feed', 'Channels', 'Log']);
});

test('exactly the active item is selected', () => {
  const tree = render(<BottomDock items={items('channels')} />);
  const selected = tree.root
    .findAllByType(Pressable)
    .filter(p => p.props.accessibilityState?.selected)
    .map(p => p.props.accessibilityLabel);
  expect(selected).toEqual(['Channels']);
});

test('pressing an item fires its onPress', () => {
  const log = jest.fn();
  const tree = render(<BottomDock items={items('feed', {log})} />);
  const logBtn = tree.root
    .findAllByType(Pressable)
    .find(p => p.props.accessibilityLabel === 'Log')!;
  act(() => logBtn.props.onPress());
  expect(log).toHaveBeenCalledTimes(1);
});
