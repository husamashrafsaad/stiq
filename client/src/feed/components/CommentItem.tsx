/**
 * CommentItem — one comment in a thread, indented by depth (PLAN.md §2 / Step 14).
 */
import React from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import {nip19} from 'nostr-tools';
import type {CommentNode} from '../thread';
import {colors, space, type as typeScale} from '../../ui/theme';

function shortNpub(pubkey: string): string {
  try {
    return `${nip19.npubEncode(pubkey).slice(0, 12)}…`;
  } catch {
    return pubkey.slice(0, 8);
  }
}

export interface CommentItemProps {
  node: CommentNode;
  collapsed: boolean;
  onToggle: () => void;
  onReply: () => void;
  /** Resolved display name for the comment author, if known (else a short npub). */
  authorName?: string | null;
  /** When true, the viewer owns the root content and may moderate this comment. */
  canModerate?: boolean;
  /** Owner action: move this comment to the mod log. */
  onModerate?: () => void;
  /** Owner action: block this comment's author from commenting on the owner's content. */
  onBlock?: () => void;
  /** When true, the viewer is a community moderator (global hide actions). */
  isModerator?: boolean;
  /** Moderator action: hide this comment community-wide. */
  onModeratorHide?: () => void;
  /** Moderator action: hide this comment's author community-wide. */
  onModeratorHideUser?: () => void;
}

export function CommentItem({
  node,
  collapsed,
  onToggle,
  onReply,
  authorName,
  canModerate,
  onModerate,
  onBlock,
  isModerator,
  onModeratorHide,
  onModeratorHideUser,
}: CommentItemProps): React.JSX.Element {
  const replyCount = node.children.length;
  const label = authorName?.trim() || shortNpub(node.event.pubkey);
  return (
    <View style={[styles.row, {marginLeft: 12 + node.depth * 16}]}>
      <Text style={styles.author}>{label}</Text>
      <Text style={styles.content}>{node.event.content}</Text>
      <View style={styles.actions}>
        <Pressable accessibilityLabel="reply" onPress={onReply}>
          <Text style={styles.action}>Reply</Text>
        </Pressable>
        {replyCount > 0 && (
          <Pressable accessibilityLabel="toggle-replies" onPress={onToggle}>
            <Text style={styles.action}>
              {collapsed ? `Show replies (${replyCount})` : 'Hide replies'}
            </Text>
          </Pressable>
        )}
        {canModerate && onModerate && (
          <Pressable accessibilityLabel="moderate-comment" onPress={onModerate}>
            <Text style={styles.modAction}>Hide</Text>
          </Pressable>
        )}
        {canModerate && onBlock && (
          <Pressable accessibilityLabel="block-commenter" onPress={onBlock}>
            <Text style={styles.modAction}>Block</Text>
          </Pressable>
        )}
        {isModerator && onModeratorHide && (
          <Pressable accessibilityLabel="mod-hide-comment" onPress={onModeratorHide}>
            <Text style={styles.modAction}>Mod: Hide</Text>
          </Pressable>
        )}
        {isModerator && onModeratorHideUser && (
          <Pressable accessibilityLabel="mod-hide-user" onPress={onModeratorHideUser}>
            <Text style={styles.modAction}>Mod: Hide user</Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {marginRight: space.md, marginVertical: 4, borderLeftColor: colors.border, borderLeftWidth: 2, paddingLeft: space.sm},
  author: {fontSize: typeScale.micro, color: colors.textMuted},
  content: {fontSize: typeScale.body, color: colors.textPrimary, marginTop: 2},
  actions: {flexDirection: 'row', marginTop: 4},
  action: {fontSize: typeScale.caption, color: colors.link, marginRight: 14},
  modAction: {fontSize: typeScale.caption, color: colors.danger, marginRight: 14},
});
