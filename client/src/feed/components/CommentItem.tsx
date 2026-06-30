/**
 * CommentItem — one comment in a thread (design spec `.comment`).
 *
 * Identity row (name · Author badge · time), the body (clamped to 4 lines past ~240 chars with a
 * "Read more"), any reference embeds, then a meta row: ✦ like, Reply, the replies toggle, and ⋯.
 * Replies are indented by depth and ride a left rail. The ⋯ opens a bottom action sheet.
 */
import React, {useState} from 'react';
import {Modal, Pressable, StyleSheet, Text, View} from 'react-native';
import Clipboard from '@react-native-clipboard/clipboard';
import {nip19} from 'nostr-tools';
import type {CommentNode} from '../thread';
import {colors} from '../../ui/theme';
import {GradientAvatar} from '../../ui/GradientAvatar';
import {RichText} from './RichText';
import {Icon} from '../../ui/icons';
import {decodeNameHeader} from '../../profile/displayName';
import {paragraphAlign} from '../../ui/textDirection';
import type {GradientSpec} from '../../media/gradient';
import type {NostrEventSummary} from '../../ui/NostrLinkPreview';

function relativeTime(ts: number): string {
  const diff = Math.floor(Date.now() / 1000) - ts;
  if (diff < 60) return 'now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h`;
  return `${Math.floor(diff / 86400)}d`;
}

const READ_MORE_CHARS = 240;

export interface CommentItemProps {
  node: CommentNode;
  collapsed: boolean;
  onToggle: () => void;
  onReply: () => void;
  authorName?: string | null;
  authorGradient?: GradientSpec;
  onAuthorPress?: () => void;
  /** This comment is by the post's author — shows an "Author" badge. */
  isOp?: boolean;
  /** First comment in its sibling group (or the very first) — drops the top divider (spec `:first-child`). */
  isFirst?: boolean;
  /** Aggregate ✦ score and whether the viewer has liked it. */
  score?: number;
  liked?: boolean;
  onLike?: () => void;
  onLookupEvent?: (id: string) => NostrEventSummary | null;
  onOpenNostrPost?: (id: string) => void;
  isModerator?: boolean;
  onModeratorHide?: () => void;
  onModeratorHideUser?: () => void;
  /** Save/bookmark this comment. */
  onSaveComment?: () => void;
  /** Mute this comment's author. */
  onMuteAuthor?: () => void;
  /** Report this comment. */
  onReportComment?: () => void;
  /** Whether this comment is currently saved (drives the Save row's ✅/🔖). */
  isSaved?: boolean;
}

export const CommentItem = React.memo(function CommentItem({
  node,
  collapsed,
  onToggle,
  onReply,
  authorName,
  authorGradient,
  onAuthorPress,
  isOp,
  isFirst,
  score,
  liked,
  onLike,
  onLookupEvent,
  onOpenNostrPost,
  isModerator,
  onModeratorHide,
  onModeratorHideUser,
  onSaveComment,
  onMuteAuthor,
  onReportComment,
  isSaved,
}: CommentItemProps): React.JSX.Element {
  const [menuOpen, setMenuOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const replyCount = node.children.length;
  const isReply = node.depth > 0;
  const npubFull = (() => {
    try { return nip19.npubEncode(node.event.pubkey); }
    catch { return node.event.pubkey; }
  })();
  const name = authorName?.trim() || `${npubFull.slice(0, 10)}…${npubFull.slice(-4)}`;
  const long = node.event.content.length > READ_MORE_CHARS;

  const copyLink = (): void => {
    try { Clipboard.setString(`nostr:${nip19.noteEncode(node.event.id)}`); }
    catch { /* malformed id — ignore */ }
    setMenuOpen(false);
  };

  return (
    <View style={[styles.comment, isReply && styles.reply, {marginLeft: node.depth * 16}, isFirst && styles.noTopBorder]}>
      <Pressable onPress={onAuthorPress} hitSlop={6} style={styles.avatarCol}>
        <GradientAvatar gradient={authorGradient} seed={npubFull} size={isReply ? 28 : 34} />
      </Pressable>

      <View style={styles.body}>
        {/* Name row */}
        <Pressable onPress={onAuthorPress} hitSlop={4} style={styles.nameRow}>
          <Text style={[styles.name, isReply && styles.nameReply]} numberOfLines={1}>{name}</Text>
          {isOp ? <Text style={styles.opBadge}>Author</Text> : null}
          <Text style={styles.when}>{relativeTime(node.event.created_at)}</Text>
        </Pressable>

        {/* Body (rich text + reference embeds + link bubbles). RichText applies per-paragraph
            direction internally; we also align the body container on the comment's first-strong
            direction (decoded past the identity header) so a single-line comment aligns right. */}
        <RichText
          style={[styles.text, paragraphAlign(decodeNameHeader(node.event.content).text)]}
          numberOfLines={long && !expanded ? 4 : undefined}
          content={node.event.content}
          onLookupEvent={onLookupEvent}
          onOpenNostrPost={onOpenNostrPost}
        />
        {long ? (
          <Pressable onPress={() => setExpanded(e => !e)} hitSlop={6}>
            <Text style={styles.showMore}>{expanded ? 'Read less' : 'Read more'}</Text>
          </Pressable>
        ) : null}

        {/* Meta row: ✦ like · Reply · replies toggle · ⋯ */}
        <View style={styles.meta}>
          {score != null ? (
            <Pressable style={styles.act} onPress={onLike} hitSlop={6} accessibilityLabel="like">
              <Text style={[styles.likeGlyph, liked && styles.likeOn]}>✦</Text>
              <Text style={[styles.likeCount, liked && styles.likeOn]}>{score}</Text>
            </Pressable>
          ) : null}
          <Pressable accessibilityLabel="reply" onPress={onReply} hitSlop={6}>
            <Text style={styles.replyAct}>Reply</Text>
          </Pressable>
          <View style={styles.spacer} />
          {replyCount > 0 ? (
            <Pressable accessibilityLabel="toggle-replies" onPress={onToggle} hitSlop={6} style={styles.toggle}>
              <Text style={styles.caret}>{collapsed ? '▸' : '▾'}</Text>
              <Text style={styles.toggleText}>
                {collapsed
                  ? `${replyCount} ${replyCount === 1 ? 'reply' : 'replies'} hidden`
                  : `${replyCount} ${replyCount === 1 ? 'reply' : 'replies'}`}
              </Text>
            </Pressable>
          ) : null}
          <Pressable accessibilityLabel="comment-more" onPress={() => setMenuOpen(true)} hitSlop={6} style={styles.moreC}>
            <Text style={styles.moreCText}>⋯</Text>
          </Pressable>
        </View>
      </View>

      {/* ⋯ action sheet */}
      <Modal visible={menuOpen} transparent animationType="fade" onRequestClose={() => setMenuOpen(false)}>
        <Pressable style={styles.sheetBack} onPress={() => setMenuOpen(false)}>
          <Pressable style={styles.sheet} onPress={() => {}}>
            <View style={styles.sheetCard}>
              <Pressable style={styles.sheetItem} onPress={copyLink}>
                <View style={styles.sheetIcon}><Icon name="🔗" size={16}/></View>
                <Text style={styles.sheetText}>Copy link</Text>
              </Pressable>
              {onSaveComment && (
                <Pressable
                  accessibilityLabel="save-comment"
                  style={styles.sheetItem}
                  onPress={() => { setMenuOpen(false); onSaveComment(); }}>
                  <View style={styles.sheetIcon}><Icon name={isSaved ? '✅' : '🔖'} size={16}/></View>
                  <Text style={styles.sheetText}>{isSaved ? 'Saved · tap to remove' : 'Save'}</Text>
                </Pressable>
              )}
              {onMuteAuthor && (
                <Pressable
                  accessibilityLabel="mute-author"
                  style={styles.sheetItem}
                  onPress={() => { setMenuOpen(false); onMuteAuthor(); }}>
                  <View style={styles.sheetIcon}><Icon name="🔕" size={16}/></View>
                  <Text style={styles.sheetText}>Mute this author</Text>
                </Pressable>
              )}
              <Pressable
                accessibilityLabel="report-comment"
                style={styles.sheetItem}
                onPress={() => { setMenuOpen(false); onReportComment?.(); }}>
                <View style={styles.sheetIcon}><Icon name="🚩" size={16}/></View>
                <Text style={[styles.sheetText, styles.sheetDanger]}>Report</Text>
              </Pressable>
              {isModerator && onModeratorHide && (
                <Pressable
                  accessibilityLabel="mod-hide-comment"
                  style={styles.sheetItem}
                  onPress={() => { setMenuOpen(false); onModeratorHide(); }}>
                  <View style={styles.sheetIcon}><Icon name="🙈" size={16}/></View>
                  <Text style={[styles.sheetText, styles.sheetDanger]}>Hide comment</Text>
                </Pressable>
              )}
              {isModerator && onModeratorHideUser && (
                <Pressable
                  accessibilityLabel="mod-hide-user"
                  style={[styles.sheetItem, styles.sheetItemLast]}
                  onPress={() => { setMenuOpen(false); onModeratorHideUser(); }}>
                  <View style={styles.sheetIcon}><Icon name="🚫" size={16}/></View>
                  <Text style={[styles.sheetText, styles.sheetDanger]}>Hide this user</Text>
                </Pressable>
              )}
            </View>
            <Pressable style={styles.sheetCancel} onPress={() => setMenuOpen(false)}>
              <Text style={styles.sheetCancelText}>Cancel</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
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
    prev.isOp === next.isOp &&
    prev.isFirst === next.isFirst &&
    prev.score === next.score &&
    prev.liked === next.liked &&
    prev.isModerator === next.isModerator &&
    prev.isSaved === next.isSaved &&
    gradSame
  );
});

const styles = StyleSheet.create({
  comment: {
    flexDirection: 'row',
    gap: 11,
    marginRight: 20,
    paddingTop: 14,
    paddingBottom: 14,
    paddingLeft: 20,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  // Replies ride a left rail. Top divider is controlled by `isFirst` (spec `:first-child` only).
  reply: {
    borderLeftWidth: 2,
    borderLeftColor: colors.border,
    paddingLeft: 16,
    paddingTop: 12,
    paddingBottom: 12,
  },
  avatarCol: {paddingTop: 0},
  noTopBorder: {borderTopWidth: 0},
  body: {flex: 1, minWidth: 0},
  nameRow: {flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8},
  name: {fontSize: 15, fontWeight: '600', color: colors.textPrimary, flexShrink: 1},
  nameReply: {fontSize: 14},
  opBadge: {
    fontSize: 10, fontWeight: '700', letterSpacing: 0.5, color: colors.accent, textTransform: 'uppercase',
    backgroundColor: colors.accentSoft, borderRadius: 4, paddingHorizontal: 6, paddingVertical: 2,
    overflow: 'hidden',
  },
  when: {fontSize: 12, fontWeight: '400', color: colors.textMuted},
  text: {fontSize: 15, lineHeight: 23, fontWeight: '400', color: colors.textPrimary, marginTop: 5},
  showMore: {color: colors.accent, fontSize: 13, fontWeight: '600', paddingTop: 7, paddingBottom: 2},
  meta: {flexDirection: 'row', alignItems: 'center', gap: 16, marginTop: 10},
  spacer: {flex: 1},
  act: {flexDirection: 'row', alignItems: 'center', gap: 5},
  likeGlyph: {fontSize: 13, fontWeight: '400', color: colors.textSecondary},
  likeCount: {fontSize: 13, fontWeight: '400', color: colors.textSecondary, fontVariant: ['tabular-nums']},
  likeOn: {color: colors.accent},
  replyAct: {fontSize: 13, color: colors.accent, fontWeight: '400'},
  toggle: {flexDirection: 'row', alignItems: 'center', gap: 5},
  caret: {fontSize: 10, fontWeight: '400', color: colors.textSecondary},
  toggleText: {fontSize: 12.5, fontWeight: '600', color: colors.textSecondary},
  moreC: {paddingHorizontal: 0},
  moreCText: {fontSize: 16, lineHeight: 16, fontWeight: '400', color: colors.textSecondary},

  // ── Action sheet ──
  sheetBack: {flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end'},
  sheet: {paddingHorizontal: 10, paddingBottom: 12},
  sheetCard: {backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 16, overflow: 'hidden', marginBottom: 8},
  sheetItem: {flexDirection: 'row', alignItems: 'center', gap: 13, paddingVertical: 15, paddingHorizontal: 18, borderBottomWidth: 1, borderBottomColor: colors.border},
  sheetItemLast: {borderBottomWidth: 0},
  sheetIcon: {width: 16, alignItems: 'center'},
  sheetText: {fontSize: 16, fontWeight: '500', color: colors.textPrimary},
  sheetDanger: {color: '#e5837a'},
  sheetCancel: {backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 16, paddingVertical: 15, alignItems: 'center'},
  sheetCancelText: {fontSize: 16, fontWeight: '600', color: colors.accent},
});
