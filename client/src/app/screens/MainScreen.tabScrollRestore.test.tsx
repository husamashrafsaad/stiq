jest.mock('../../config', () => ({...jest.requireActual('../../config'), TIMING_JITTER: false}));

import 'react-native';
import React from 'react';
import {FlatList} from 'react-native';
import renderer, {act} from 'react-test-renderer';
import {MainScreen, type MainScreenProps} from './MainScreen';
import {FeedList} from '../../feed/components/FeedList';
import {BottomDock} from '../../ui/BottomDock';

/**
 * Tab-switch scroll survival — Phase 4.1 (PLAN_UI_SMOOTHNESS_OVERHAUL_2026-07-22.md) upgraded the
 * old FIX 2 save/restore into the STRONGER property this suite now asserts: the tab bodies never
 * unmount on a dock press at all (TabLayer keeps them mounted, hidden via opacity — never
 * display:none, which resets Android FlatList offsets), so the native scroll position survives by
 * construction and NO programmatic re-scroll happens on tab-return. FIX 3 is unchanged: the
 * jump-to-top bubble is re-derived pre-paint from the same offset ref the moment the feed tab
 * becomes current.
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

function tabLayer(tree: renderer.ReactTestRenderer, id: string): renderer.ReactTestInstance {
  const host = tree.root.findAll(
    n => n.props?.testID === id && typeof n.props?.pointerEvents === 'string',
  )[0];
  if (!host) throw new Error(`tab layer ${id} not mounted`);
  return host;
}

afterEach(async () => {
  await act(async () => {
    await new Promise<void>(resolve => setImmediate(resolve));
  });
  jest.restoreAllMocks();
});

describe('MainScreen tab-switch scroll survival (Phase 4.1) + stale jump bubble (FIX 3)', () => {
  it('keeps the FeedList mounted (hidden, untouchable) across a dock round-trip and never re-scrolls programmatically', async () => {
    const scrollToOffset = jest.spyOn(FlatList.prototype, 'scrollToOffset').mockImplementation(noop);

    let tree!: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(
        <MainScreen {...(baseProps as MainScreenProps)} feed={emptyFeed} inbox={[]} channels={[]} />,
      );
    });

    // The list's first content measurement after its ONE real mount consumes the one-shot restore
    // (a no-op at offset 0) — on device this fires right after mount; the test renderer never
    // fires layout events on its own, so replay it here to match reality.
    act(() => {
      tree.root.findByType(FlatList).props.onContentSizeChange();
    });
    expect(scrollToOffset).not.toHaveBeenCalled();

    // Scroll the feed well past the old restore/jump threshold.
    scrollFeedTo(tree, 300);
    expect(scrollToOffset).not.toHaveBeenCalled(); // a LIVE scroll never programmatically re-scrolls

    // Leave the feed tab: the list must STAY mounted — hidden by opacity, never display:none
    // (Android resets a FlatList's offset when display'd away), and untouchable.
    dockPress(tree, 'channels');
    expect(tree.root.findAllByType(FeedList)).toHaveLength(1);
    const hiddenFeed = tabLayer(tree, 'tab-layer-feed');
    expect(hiddenFeed.props.pointerEvents).toBe('none');
    const flat = Object.assign(
      {},
      ...[hiddenFeed.props.style].flat(Infinity).filter(Boolean),
    ) as Record<string, unknown>;
    expect(flat.opacity).toBe(0);
    expect(flat.display).toBeUndefined();

    // Return: same mounted list, native offset intact — so NO programmatic restore may fire, not
    // even via a later content measurement (the one-shot restore only ever ran on a real mount).
    dockPress(tree, 'feed');
    expect(tree.root.findAllByType(FeedList)).toHaveLength(1);
    expect(tabLayer(tree, 'tab-layer-feed').props.pointerEvents).toBe('box-none');
    act(() => {
      tree.root.findByType(FlatList).props.onContentSizeChange();
    });
    expect(scrollToOffset).not.toHaveBeenCalled();
  });

  it('shows the jump-to-top bubble immediately on tab-return when the live offset is past the threshold', async () => {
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

    // Re-derived synchronously (pre-paint) from the same offset ref (FIX 3) — the bubble is never
    // left describing a position the list isn't at.
    expect(tree.root.findByType(BottomDock).props.jump?.visible).toBe(true);
  });

  it('hides the jump-to-top bubble on tab-return when the feed sits at the top', async () => {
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
