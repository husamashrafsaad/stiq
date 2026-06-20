/**
 * ThreadView — renders a nested comment thread with collapse/expand (PLAN.md §2 / Step 14).
 */
import React, {useState} from 'react';
import {FlatList, StyleSheet, Text, View} from 'react-native';
import type {Event} from 'nostr-tools/pure';
import type {CommentNode} from '../thread';
import {visibleNodes} from '../collapse';
import {CommentItem} from './CommentItem';
import {colors, space, type as typeScale} from '../../ui/theme';

export interface ThreadViewProps {
  nodes: CommentNode[];
  onReply?: (node: CommentNode) => void;
  /** Moderator-only: decrypt the real author from a comment event. */
  getRevealedAuthor?: (event: Event) => string | null;
}

export function ThreadView({nodes, onReply, getRevealedAuthor}: ThreadViewProps): React.JSX.Element {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());

  const toggle = (id: string): void => {
    setCollapsed(prev => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const visible = visibleNodes(nodes, collapsed);
  if (visible.length === 0) {
    return (
      <View style={styles.empty}>
        <Text style={styles.emptyText}>No comments yet.</Text>
      </View>
    );
  }

  return (
    <FlatList
      data={visible}
      keyExtractor={node => node.event.id}
      renderItem={({item}) => (
        <CommentItem
          node={item}
          collapsed={collapsed.has(item.event.id)}
          onToggle={() => toggle(item.event.id)}
          onReply={() => onReply?.(item)}
          revealedAuthor={getRevealedAuthor ? getRevealedAuthor(item.event) : undefined}
        />
      )}
    />
  );
}

const styles = StyleSheet.create({
  empty: {padding: space.xl, alignItems: 'center'},
  emptyText: {color: colors.textSecondary, fontSize: typeScale.label},
});
