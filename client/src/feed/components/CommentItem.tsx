/**
 * CommentItem — one comment in a thread, indented by depth (PLAN.md §2 / Step 14).
 */
import React from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import {nip19} from 'nostr-tools';
import type {CommentNode} from '../thread';
import {colors, space, radius, type as typeScale, weight} from '../../ui/theme';
import {decodeNameHeader} from '../../profile/displayName';
import {GradientAvatar} from '../../ui/GradientAvatar';
import type {GradientSpec} from '../../media/gradient';

function relativeTime(ts: number): string {
  const diff = Math.floor(Date.now() / 1000) - ts;
  if (diff < 60) return 'now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h`;
  return `${Math.floor(diff / 86400)}d`;
}

export interface CommentItemProps {
  node: CommentNode;
  collapsed: boolean;
  onToggle: () => void;
  onReply: () => void;
  authorName?: string | null;
  authorGradient?: GradientSpec;
  /** Tapping the avatar/name opens this author's profile. */
  onAuthorPress?: () => void;
  isModerator?: boolean;
  onModeratorHide?: () => void;
  onModeratorHideUser?: () => void;
}

export const CommentItem = React.memo(function CommentItem({
  node,
  collapsed,
  onToggle,
  onReply,
  authorName,
  authorGradient,
  onAuthorPress,
  isModerator,
  onModeratorHide,
  onModeratorHideUser,
}: CommentItemProps): React.JSX.Element {
  const replyCount = node.children.length;
  const npubFull = (() => {
    try { return nip19.npubEncode(node.event.pubkey); }
    catch { return node.event.pubkey; }
  })();
  const name = authorName?.trim();
  const shortNp = `${npubFull.slice(0, 10)}…${npubFull.slice(-4)}`;
  const body = decodeNameHeader(node.event.content).text;

  return (
    <View style={[styles.card, {marginLeft: space.md + node.depth * 16}]}>
      {/* Avatar — tappable to open profile */}
      <Pressable onPress={onAuthorPress} hitSlop={8} style={styles.avatarCol}>
        <GradientAvatar gradient={authorGradient} seed={npubFull} size={40} />
      </Pressable>

      <View style={styles.body}>
        {/* Author row — name + npub + time */}
        <Pressable onPress={onAuthorPress} hitSlop={4} style={styles.authorRow}>
          {name ? (
            <Text style={styles.authorName} numberOfLines={1}>{name}</Text>
          ) : null}
          <Text style={styles.authorNpub} numberOfLines={1}>{shortNp}</Text>
          <Text style={styles.timeDot}>·</Text>
          <Text style={styles.time}>{relativeTime(node.event.created_at)}</Text>
        </Pressable>

        {/* Comment body */}
        <Text style={styles.content}>{body}</Text>

        {/* Action row */}
        <View style={styles.metaRow}>
          <Pressable accessibilityLabel="reply" onPress={onReply} hitSlop={6}>
            <Text style={styles.actionBtn}>↩ Reply</Text>
          </Pressable>
          {replyCount > 0 && (
            <Pressable accessibilityLabel="toggle-replies" onPress={onToggle} hitSlop={6}>
              <Text style={styles.toggleBtn}>
                {collapsed
                  ? `▼ ${replyCount} ${replyCount === 1 ? 'reply' : 'replies'}`
                  : '▲ Collapse'}
              </Text>
            </Pressable>
          )}
          {isModerator && onModeratorHide && (
            <Pressable accessibilityLabel="mod-hide-comment" onPress={onModeratorHide} hitSlop={6}>
              <Text style={styles.modAction}>Mod: Hide</Text>
            </Pressable>
          )}
          {isModerator && onModeratorHideUser && (
            <Pressable accessibilityLabel="mod-hide-user" onPress={onModeratorHideUser} hitSlop={6}>
              <Text style={styles.modAction}>Mod: Hide user</Text>
            </Pressable>
          )}
        </View>
      </View>
    </View>
  );
// Custom comparator: skip re-render unless this comment's own rendered data changed. node.event is a
// stable store reference, so during relay sync (when ThreadView rebuilds fresh CommentNode wrappers
// every render) unchanged comments keep skipping. Callback props are ignored — they delegate to the
// same stable parent handlers.
}, (prev, next) => {
  const a = prev.authorGradient;
  const b = next.authorGradient;
  const gradSame =
    (!a && !b) ||
    (!!a && !!b && a.type === b.type && a.angle === b.angle &&
      a.stops.length === b.stops.length && a.stops.every((s, i) => s === b.stops[i]));
  return (
    prev.node.event.id === next.node.event.id &&
    prev.node.children.length === next.node.children.length &&
    prev.node.depth === next.node.depth &&
    prev.collapsed === next.collapsed &&
    prev.authorName === next.authorName &&
    prev.isModerator === next.isModerator &&
    gradSame
  );
});

const styles = StyleSheet.create({
  card: {
    flexDirection: 'row',
    gap: space.sm,
    marginRight: space.md,
    marginTop: space.sm,
    padding: space.md,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
  },
  avatarCol: {paddingTop: 2},
  body: {flex: 1, minWidth: 0},
  authorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'nowrap',
    gap: space.xs,
    marginBottom: space.xs,
  },
  authorName: {
    fontSize: typeScale.label,
    color: colors.textPrimary,
    fontWeight: weight.semibold,
    flexShrink: 1,
  },
  authorNpub: {
    fontSize: typeScale.caption,
    color: colors.textMuted,
    fontFamily: 'monospace',
    flexShrink: 1,
  },
  timeDot: {fontSize: typeScale.caption, color: colors.textMuted},
  time: {fontSize: typeScale.caption, color: colors.textMuted},
  content: {fontSize: typeScale.body, color: colors.textPrimary, lineHeight: 24},
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: space.md,
    marginTop: space.sm,
  },
  actionBtn: {fontSize: typeScale.caption, color: colors.accent, fontWeight: weight.semibold},
  toggleBtn: {fontSize: typeScale.caption, color: colors.textSecondary, fontWeight: weight.semibold},
  modAction: {fontSize: typeScale.caption, color: colors.danger, fontWeight: weight.semibold},
});
