jest.mock('../../config', () => ({...jest.requireActual('../../config'), TIMING_JITTER: false}));

import 'react-native';
import React from 'react';
import {FlatList} from 'react-native';
import renderer, {act} from 'react-test-renderer';
import {MainScreen, type MainScreenProps} from './MainScreen';
import {FeedList} from '../../feed/components/FeedList';
import {BottomDock} from '../../ui/BottomDock';

/**
 * FIX 2 (tab-switch scroll restore) + FIX 3 (stale jump bubble).
 *
 * The Feed tab body unmounts on tab switch (`{tab === 'feed' && …}` in MainScreen), so a fresh
 * FeedList always mounts at offset 0. `feedScrollYRef` remembers the last live offset;
 * FeedList's `restoreOffset` prop replays it ONCE via the one-shot `onContentSizeChange` idiom.
 * `useScrollChrome`'s `syncOffset` (wired via a pre-paint `useLayoutEffect`) re-derives the
 * jump-to-top bubble from that SAME ref the instant the feed tab becomes current, so the bubble is
 * never left describing the pre-switch (offset-0) render.
 */

const noop = (): void => undefined;

const baseProps: Partial<MainScreenProps> = {
  currentUserPubkey: 'a'.repeat(64),
  isModerator: false,
  sendStatus: new Map(),
  onVote: noop,
  onCreateChannel: noop,
  onPostToChannel: noop,
  onGetThread: () => [],
  onGetChannelMessages: () => [],
  onSubmit: noop,
  onSendDm: noop,
};

const emptyFeed = {items: [], log: []};

function dockPress(tree: renderer.ReactTestRenderer, key: 'feed' | 'channels' | 'log'): void {
  const dock = tree.root.findByType(BottomDock);
  const item = (dock.props.items as Array<{key: string; onPress: () => void}>).find(i => i.key === key)!;
  act(() => { item.onPress(); });
}

function scrollFeedTo(tree: renderer.ReactTestRenderer, y: number): void {
  const list = tree.root.findByType(FeedList);
  act(() => {
    (list.props.onScroll as (e: unknown) => void)({nativeEvent: {contentOffset: {y}}});
  });
}

afterEach(async () => {
  await act(async () => {
    await new Promise<void>(resolve => setImmediate(resolve));
  });
  jest.restoreAllMocks();
});

describe('MainScreen tab-switch scroll restore (FIX 2 + FIX 3)', () => {
  it('restores the saved offset exactly once on remount, and never again after a later onContentSizeChange', async () => {
    const scrollToOffset = jest.spyOn(FlatList.prototype, 'scrollToOffset').mockImplementation(noop);

    let tree!: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(
        <MainScreen {...(baseProps as MainScreenProps)} feed={emptyFeed} inbox={[]} channels={[]} />,
      );
    });

    // Scroll the feed well past the restore/jump threshold.
    scrollFeedTo(tree, 300);
    expect(scrollToOffset).not.toHaveBeenCalled(); // a LIVE scroll never programmatically re-scrolls

    // Leave the feed tab (unmounts FeedList) and come back (remounts it fresh, at offset 0 until
    // restored).
    dockPress(tree, 'channels');
    expect(tree.root.findAllByType(FeedList)).toHaveLength(0);
    dockPress(tree, 'feed');
    expect(tree.root.findAllByType(FeedList)).toHaveLength(1);

    // The freshly-mounted list's first content measurement triggers the one-shot restore.
    act(() => {
      tree.root.findByType(FlatList).props.onContentSizeChange();
    });
    expect(scrollToOffset).toHaveBeenCalledTimes(1);
    expect(scrollToOffset).toHaveBeenCalledWith({offset: 300, animated: false});

    // A LATER content-size change (e.g. loadMore, a live prepend, pull-to-refresh landing) must
    // NOT re-fire the restore — the one-shot flag is per-mount, not per-measurement.
    act(() => {
      tree.root.findByType(FlatList).props.onContentSizeChange();
    });
    expect(scrollToOffset).toHaveBeenCalledTimes(1);
  });

  it('shows the jump-to-top bubble immediately on tab-return when the saved offset is past the threshold', async () => {
    jest.spyOn(FlatList.prototype, 'scrollToOffset').mockImplementation(noop);

    let tree!: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(
        <MainScreen {...(baseProps as MainScreenProps)} feed={emptyFeed} inbox={[]} channels={[]} />,
      );
    });

    scrollFeedTo(tree, 300);
    // The feed's return-to-top control is the dock row's ↑ bubble now — assert via the jump prop
    // MainScreen hands the dock (same signal that drives the bubble's mount/animation).
    expect(tree.root.findByType(BottomDock).props.jump?.visible).toBe(true);

    dockPress(tree, 'channels');
    dockPress(tree, 'feed');

    // Re-derived synchronously (pre-paint) from the SAME ref that drives the FlatList restore —
    // correct even before the freshly-mounted FlatList has fired its own onContentSizeChange.
    expect(tree.root.findByType(BottomDock).props.jump?.visible).toBe(true);
  });

  it('hides the jump-to-top bubble on tab-return when the saved offset was at the top', async () => {
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(
        <MainScreen {...(baseProps as MainScreenProps)} feed={emptyFeed} inbox={[]} channels={[]} />,
      );
    });

    // Never scrolled — feedScrollYRef stays at its initial 0.
    expect(tree.root.findByType(BottomDock).props.jump?.visible).toBe(false);

    dockPress(tree, 'channels');
    dockPress(tree, 'feed');

    expect(tree.root.findByType(BottomDock).props.jump?.visible).toBe(false);
  });
});
