/**
 * ThreadView — renders a nested comment thread with collapse/expand (PLAN.md §2 / Step 14).
 */
import React, {useState} from 'react';
import {FlatList, StyleSheet, Text, View} from 'react-native';
import type {CommentNode} from '../thread';
import {visibleNodes} from '../collapse';
import {CommentItem} from './CommentItem';

export interface ThreadViewProps {
  nodes: CommentNode[];
  onReply?: (node: CommentNode) => void;
}

export function ThreadView({nodes, onReply}: ThreadViewProps): React.JSX.Element {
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
        />
      )}
    />
  );
}

const styles = StyleSheet.create({
  empty: {padding: 20, alignItems: 'center'},
  emptyText: {color: '#8a8a8a', fontSize: 13},
});
