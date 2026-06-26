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
  /** Resolve a comment author's display name (else a short npub is shown). */
  getAuthorName?: (event: Event) => string | null;
  /** When true, the viewer owns the root content and may moderate comments. */
  canModerate?: boolean;
  /** Owner action: move a comment to the mod log. */
  onModerate?: (event: Event) => void;
  /** Owner action: block a comment's author. */
  onBlock?: (event: Event) => void;
  /** When true, the viewer is a community moderator (global comment hide actions). */
  isModerator?: boolean;
  /** Moderator action: hide a comment community-wide. */
  onModeratorHide?: (event: Event) => void;
  /** Moderator action: hide a comment's author community-wide. */
  onModeratorHideUser?: (event: Event) => void;
  /** Optional content rendered above the comment list (e.g. the post body). */
  listHeader?: React.ReactElement;
}

export function ThreadView({nodes, onReply, getAuthorName, canModerate, onModerate, onBlock, isModerator, onModeratorHide, onModeratorHideUser, listHeader}: ThreadViewProps): React.JSX.Element {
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
  return (
    <FlatList
      data={visible}
      keyExtractor={node => node.event.id}
      ListHeaderComponent={listHeader}
      ListEmptyComponent={
        <View style={styles.empty}>
          <Text style={styles.emptyText}>No comments yet.</Text>
        </View>
      }
      renderItem={({item}) => (
        <CommentItem
          node={item}
          collapsed={collapsed.has(item.event.id)}
          onToggle={() => toggle(item.event.id)}
          onReply={() => onReply?.(item)}
          authorName={getAuthorName ? getAuthorName(item.event) : undefined}
          canModerate={canModerate}
          onModerate={onModerate ? () => onModerate(item.event) : undefined}
          onBlock={onBlock ? () => onBlock(item.event) : undefined}
          isModerator={isModerator}
          onModeratorHide={onModeratorHide ? () => onModeratorHide(item.event) : undefined}
          onModeratorHideUser={onModeratorHideUser ? () => onModeratorHideUser(item.event) : undefined}
        />
      )}
    />
  );
}

const styles = StyleSheet.create({
  empty: {padding: space.xl, alignItems: 'center'},
  emptyText: {color: colors.textSecondary, fontSize: typeScale.label},
});
