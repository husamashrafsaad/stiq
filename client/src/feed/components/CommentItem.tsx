/**
 * CommentItem — one comment in a thread, indented by depth (PLAN.md §2 / Step 14).
 */
import React from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import {nip19} from 'nostr-tools';
import type {CommentNode} from '../thread';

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
  /** Moderator-only: the decrypted author (§3.6). Shown when present; "Anonymous" otherwise. */
  revealedAuthor?: string | null;
}

export function CommentItem({
  node,
  collapsed,
  onToggle,
  onReply,
  revealedAuthor,
}: CommentItemProps): React.JSX.Element {
  const replyCount = node.children.length;
  const label = revealedAuthor ? `${shortNpub(revealedAuthor)} (revealed)` : 'Anonymous';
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
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {marginRight: 12, marginVertical: 4, borderLeftColor: '#222', borderLeftWidth: 2, paddingLeft: 8},
  author: {fontSize: 11, color: '#8a8a8a'},
  content: {fontSize: 14, color: '#e8e8e8', marginTop: 2},
  actions: {flexDirection: 'row', marginTop: 4},
  action: {fontSize: 12, color: '#9ecbff', marginRight: 14},
});
