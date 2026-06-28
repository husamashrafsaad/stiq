/**
 * ThreadView — renders a nested comment thread with collapse/expand (PLAN.md §2 / Step 14).
 * Root-level comments that have replies start collapsed so the thread isn't overwhelming.
 */
import React, {useCallback, useState} from 'react';
import {FlatList, StyleSheet, Text, View} from 'react-native';
import type {Event} from 'nostr-tools/pure';
import type {CommentNode} from '../thread';
import {visibleNodes} from '../collapse';
import {CommentItem} from './CommentItem';
import {colors, space, type as typeScale} from '../../ui/theme';

export interface ThreadViewProps {
  nodes: CommentNode[];
  onReply?: (node: CommentNode) => void;
  getAuthorName?: (event: Event) => string | null;
  getAuthorGradient?: (event: Event) => import('../../media/gradient').GradientSpec | undefined;
  /** Tapping an author's avatar/name navigates to their profile. */
  onAuthorPress?: (pubkey: string) => void;
  isModerator?: boolean;
  onModeratorHide?: (event: Event) => void;
  onModeratorHideUser?: (event: Event) => void;
  listHeader?: React.ReactElement;
}

export function ThreadView({
  nodes,
  onReply,
  getAuthorName,
  getAuthorGradient,
  onAuthorPress,
  isModerator,
  onModeratorHide,
  onModeratorHideUser,
  listHeader,
}: ThreadViewProps): React.JSX.Element {
  // Root-level nodes that have replies start collapsed so the thread isn't overwhelming.
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => {
    const s = new Set<string>();
    nodes.forEach(n => { if (n.children.length > 0) s.add(n.event.id); });
    return s;
  });

  const toggle = useCallback((id: string): void => {
    setCollapsed(prev => {
      const next = new Set(prev);
      if (next.has(id)) { next.delete(id); } else { next.add(id); }
      return next;
    });
  }, []);

  const renderItem = useCallback(({item}: {item: import('../thread').CommentNode & {depth: number}}) => (
    <CommentItem
      node={item}
      collapsed={collapsed.has(item.event.id)}
      onToggle={() => toggle(item.event.id)}
      onReply={() => onReply?.(item)}
      authorName={getAuthorName ? getAuthorName(item.event) : undefined}
      authorGradient={getAuthorGradient ? getAuthorGradient(item.event) : undefined}
      onAuthorPress={onAuthorPress ? () => onAuthorPress(item.event.pubkey) : undefined}
      isModerator={isModerator}
      onModeratorHide={onModeratorHide ? () => onModeratorHide(item.event) : undefined}
      onModeratorHideUser={onModeratorHideUser ? () => onModeratorHideUser(item.event) : undefined}
    />
  ), [collapsed, toggle, onReply, getAuthorName, getAuthorGradient, onAuthorPress, isModerator, onModeratorHide, onModeratorHideUser]);

  const visible = visibleNodes(nodes, collapsed);
  return (
    <FlatList
      data={visible}
      keyExtractor={node => node.event.id}
      ListHeaderComponent={listHeader}
      removeClippedSubviews
      maxToRenderPerBatch={8}
      windowSize={5}
      ListEmptyComponent={
        <View style={styles.empty}>
          <Text style={styles.emptyText}>No comments yet.</Text>
        </View>
      }
      renderItem={renderItem}
    />
  );
}

const styles = StyleSheet.create({
  empty: {padding: space.xl, alignItems: 'center'},
  emptyText: {color: colors.textSecondary, fontSize: typeScale.body},
});
