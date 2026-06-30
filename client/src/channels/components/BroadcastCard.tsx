/**
 * BroadcastCard — the ONE channel-message card, shared by public channels (ChannelView) AND
 * private/broadcast channels (GroupView). It owns the card chrome + body + reaction chips + footer
 * (💬 counter / time / ⋯) + the ⋯ action sheet + the expandable comment thread + composer, so a
 * public and a private channel post are pixel-for-pixel identical save for the author header.
 *
 * Channel-vs-group differences are passed in as plain props (commentsEnabled, onTogglePin,
 * onToggleReplies, onPostComment, …) — this component never branches on protocol.
 */
import React, {useMemo, useState} from 'react';
import {Alert, Clipboard, Modal, Pressable, StyleSheet, Text, TextInput, View} from 'react-native';
import type {Event} from 'nostr-tools/pure';
import {nip19} from 'nostr-tools';
import type {SendStatus} from '../../nostr/outbox';
import type {CommentNode} from '../../feed/thread';
import type {GradientSpec} from '../../media/gradient';
import type {EmojiTally} from '../reactions';
import {type NostrEventSummary} from '../../ui/NostrLinkPreview';
import {SendProgress} from '../../feed/components/SendProgress';
import {decodeNameHeader} from '../../profile/displayName';
import {colors, space, radius, type as typeScale, weight} from '../../ui/theme';
import {colors as ct, ctType, ctTracking, ctRadius, ctSpace, ctWeight} from '../tokens';
import {
  CommentThread,
  MessageBody,
  MessageCard,
  MessageFooter,
  ReactionChips,
  npubFor,
  relativeTime,
} from './primitives';

export interface BroadcastCardProps {
  event: Event;
  /** Show the per-message author header (private/broadcast channels; false for owner-voiced public). */
  showAuthor?: boolean;
  authorName?: string;
  authorGradient?: GradientSpec;
  /** Trailing node in the author header (e.g. an ADMIN badge). */
  authorTrailing?: React.ReactNode;
  /** Optimistic send status (channels); omit for group posts. */
  status?: SendStatus;
  onRetry?: () => void;
  onCancel?: () => void;
  /** The configured reaction emoji set (chips render only when non-empty). */
  reactionEmojis: string[];
  /** This message's per-emoji tallies (count + whether the viewer reacted). */
  reactions: EmojiTally[];
  onReact?: (emoji: string) => void;
  /** Whether the comment thread is available (replies open, or the viewer is owner/admin). */
  commentsEnabled: boolean;
  /** Comment count from the parent's single bulk pass. */
  commentCount: number;
  onGetThread?: (messageId: string) => CommentNode[];
  /** Post a comment on THIS message (pre-bound to its id/author/kind). */
  onPostComment?: (content: string) => void;
  getCommentAuthorName?: (pubkey: string) => string | undefined;
  getCommentAuthorGradient?: (pubkey: string) => GradientSpec | undefined;
  canModerate?: boolean;
  onModerate?: (id: string, authorPubkey: string, action: 'hide' | 'hideUser') => void;
  /** Resolve a referenced nostr: event for inline REFERENCED cards. */
  onLookupEvent?: (id: string) => NostrEventSummary | null;
  /** Tap a REFERENCED card → open that event. */
  onOpenRef?: (id: string) => void;
  /** Open this message full-screen (single-post view). */
  onOpenMessage?: () => void;
  // ── ⋯ action-sheet actions (each row shows only when its handler is provided) ──
  isMine?: boolean;
  edited?: boolean;
  onEdit?: () => void;
  isPinned?: boolean;
  onTogglePin?: () => void;
  /** Pinned posts collapse to a bar until expanded (channels only). */
  pinnedExpanded?: boolean;
  onTogglePinExpand?: () => void;
  /** Owner/admin: open/close this post's replies. `repliesOn` drives the row label/icon. */
  repliesOn?: boolean;
  onToggleReplies?: () => void;
  onSaveToEmbed?: () => void;
  onMuteAuthor?: () => void;
  onReport?: () => void;
}

export const BroadcastCard = React.memo(function BroadcastCard({
  event,
  showAuthor,
  authorName,
  authorGradient,
  authorTrailing,
  status,
  onRetry,
  onCancel,
  reactions,
  onReact,
  commentsEnabled,
  commentCount,
  onGetThread,
  onPostComment,
  getCommentAuthorName,
  getCommentAuthorGradient,
  canModerate,
  onModerate,
  onLookupEvent,
  onOpenRef,
  onOpenMessage,
  isMine,
  edited,
  onEdit,
  isPinned,
  onTogglePin,
  pinnedExpanded,
  onTogglePinExpand,
  repliesOn,
  onToggleReplies,
  onSaveToEmbed,
  onMuteAuthor,
  onReport,
}: BroadcastCardProps): React.JSX.Element {
  const [expanded, setExpanded] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [commentDraft, setCommentDraft] = useState('');

  const copyLink = (): void => {
    try {
      Clipboard.setString(nip19.neventEncode({id: event.id, author: event.pubkey}));
      Alert.alert('Link copied');
    } catch { /* encoding can't realistically fail for a valid id */ }
  };
  const act = (fn?: () => void) => () => { setMenuOpen(false); fn?.(); };
  // Fetch the thread (a store scan) ONLY while expanded; the count badge uses the bulk prop.
  const fullThread = useMemo(
    () => (expanded && onGetThread ? onGetThread(event.id) : null),
    [expanded, event.id, onGetThread],
  );

  const submitComment = (): void => {
    if (commentDraft.trim() && onPostComment) {
      onPostComment(commentDraft.trim());
      setCommentDraft('');
    }
  };

  const npub = npubFor(event.pubkey);

  // The pinned post collapses to a compact bar until tapped (only the pinned post collapses).
  if (isPinned && !pinnedExpanded) {
    const preview = decodeNameHeader(event.content).text.replace(/\s+/g, ' ').trim();
    return (
      <Pressable style={s.pinnedCollapsed} onPress={onTogglePinExpand}>
        <Text style={s.pinnedLabel}>📌 Pinned</Text>
        <Text style={s.pinnedPreview} numberOfLines={1}>{preview}</Text>
        <Text style={s.pinnedChevron}>▾</Text>
      </Pressable>
    );
  }

  return (
    <MessageCard
      authored={!!showAuthor}
      authorNpub={npub}
      authorName={authorName?.trim()}
      authorGradient={authorGradient}
      authorTrailing={authorTrailing}
      onPress={onOpenMessage}>
      {isPinned && (
        <Pressable style={s.pinnedToggleRow} onPress={onTogglePinExpand} hitSlop={6}>
          <Text style={s.pinnedLabel}>📌 Pinned</Text>
          <Text style={s.pinnedChevron}>▴</Text>
        </Pressable>
      )}
      <MessageBody content={event.content} onLookupEvent={onLookupEvent} onOpenRef={onOpenRef} />
      <MessageFooter
        time={relativeTime(event.created_at) + (edited ? ' · edited' : '')}
        leading={<ReactionChips inline reactions={reactions} onReact={onReact} />}
        comment={
          commentsEnabled && onGetThread
            ? {
                label: expanded ? '▲ comments' : `💬 ${commentCount > 0 ? commentCount : 'reply'}`,
                onPress: () => setExpanded(e => !e),
              }
            : undefined
        }
        trailing={<SendProgress status={status} onRetry={onRetry} onCancel={onCancel} size={14} />}
        onMenu={() => setMenuOpen(true)}
      />

      <Modal visible={menuOpen} transparent animationType="fade" onRequestClose={() => setMenuOpen(false)}>
        <Pressable style={s.sheetBackdrop} onPress={() => setMenuOpen(false)} />
        <View style={s.sheetWrap}>
          <View style={s.sheetCard}>
          <Pressable style={s.menuRow} onPress={act(copyLink)}>
            <Text style={s.menuIcon}>🔗</Text><Text style={s.menuLabel}>Copy link</Text>
          </Pressable>
          {isMine && onEdit && (
            <Pressable style={s.menuRow} onPress={act(onEdit)}>
              <Text style={s.menuIcon}>✏️</Text><Text style={s.menuLabel}>Edit</Text>
            </Pressable>
          )}
          {onTogglePin && (
            <Pressable style={s.menuRow} onPress={act(onTogglePin)}>
              <Text style={s.menuIcon}>📌</Text>
              <Text style={s.menuLabel}>{isPinned ? 'Unpin from channel' : 'Pin to channel'}</Text>
            </Pressable>
          )}
          {onToggleReplies && (
            <Pressable style={s.menuRow} onPress={act(onToggleReplies)}>
              <Text style={s.menuIcon}>{repliesOn ? '🔕' : '💬'}</Text>
              <Text style={s.menuLabel}>{repliesOn ? 'Turn off replies' : 'Turn on replies'}</Text>
            </Pressable>
          )}
          {onSaveToEmbed && (
            <Pressable style={s.menuRow} onPress={act(onSaveToEmbed)}>
              <Text style={s.menuIcon}>🔖</Text><Text style={s.menuLabel}>Save to embed later</Text>
            </Pressable>
          )}
          {onMuteAuthor && (
            <Pressable style={s.menuRow} onPress={act(onMuteAuthor)}>
              <Text style={s.menuIcon}>🔕</Text><Text style={s.menuLabel}>Mute this author</Text>
            </Pressable>
          )}
          {canModerate && onModerate && (
            <Pressable
              style={s.menuRow}
              onPress={act(() => Alert.alert('Hide this message?', 'It will be removed from your channel and logged.', [
                {text: 'Cancel', style: 'cancel'},
                {text: 'Hide', style: 'destructive', onPress: () => onModerate(event.id, event.pubkey, 'hide')},
              ]))}>
              <Text style={s.menuIcon}>🚫</Text><Text style={[s.menuLabel, s.menuDanger]}>Hide message</Text>
            </Pressable>
          )}
          {onReport && (
            <Pressable style={[s.menuRow, s.menuRowLast]} onPress={act(onReport)}>
              <Text style={s.menuIcon}>🚩</Text><Text style={[s.menuLabel, s.menuDanger]}>Report</Text>
            </Pressable>
          )}
          </View>
          <Pressable style={s.sheetCancel} onPress={() => setMenuOpen(false)}>
            <Text style={s.sheetCancelText}>Cancel</Text>
          </Pressable>
        </View>
      </Modal>
      {expanded && (
        <View style={s.commentSection}>
          {fullThread && fullThread.length > 0 ? (
            <CommentThread
              nodes={fullThread}
              canModerate={canModerate}
              onModerate={onModerate}
              getAuthorName={getCommentAuthorName}
              getAuthorGradient={getCommentAuthorGradient}
            />
          ) : (
            <Text style={s.noComments}>No replies yet.</Text>
          )}
          {onPostComment && commentsEnabled && (
            <View style={s.commentComposer}>
              <TextInput
                style={s.commentInput}
                value={commentDraft}
                onChangeText={setCommentDraft}
                placeholder="Reply…"
                placeholderTextColor={colors.textMuted}
                multiline
                blurOnSubmit={false}
              />
              <Pressable
                style={[s.commentSendBtn, !commentDraft.trim() && s.commentSendBtnDisabled]}
                onPress={submitComment}
                disabled={!commentDraft.trim()}
              >
                <Text style={s.commentSendBtnText}>↑</Text>
              </Pressable>
            </View>
          )}
        </View>
      )}
    </MessageCard>
  );
}, (prev, next) => {
  const a = prev.authorGradient;
  const b = next.authorGradient;
  const gradSame =
    (!a && !b) ||
    (!!a && !!b && a.type === b.type && a.angle === b.angle &&
      a.stops.length === b.stops.length && a.stops.every((st, i) => st === b.stops[i]));
  const reactSame =
    prev.reactions.length === next.reactions.length &&
    prev.reactions.every((r, i) => {
      const n = next.reactions[i];
      return !!n && r.emoji === n.emoji && r.count === n.count && r.mine === n.mine;
    });
  return (
    prev.event.id === next.event.id &&
    prev.event.content === next.event.content &&
    prev.edited === next.edited &&
    prev.isMine === next.isMine &&
    prev.status === next.status &&
    prev.commentCount === next.commentCount &&
    prev.canModerate === next.canModerate &&
    prev.authorName === next.authorName &&
    prev.commentsEnabled === next.commentsEnabled &&
    prev.repliesOn === next.repliesOn &&
    prev.isPinned === next.isPinned &&
    prev.pinnedExpanded === next.pinnedExpanded &&
    prev.showAuthor === next.showAuthor &&
    reactSame &&
    gradSame
  );
});

const s = StyleSheet.create({
  pinnedCollapsed: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    marginHorizontal: ctSpace.side,
    marginTop: ctSpace.stackGap,
    backgroundColor: ct.surfaceAlt,
    borderWidth: 1,
    borderColor: ct.border,
    borderRadius: ctRadius.pinned,
    paddingVertical: 10,
    paddingHorizontal: 13,
  },
  pinnedToggleRow: {flexDirection: 'row', alignItems: 'center', gap: 7, paddingBottom: 9},
  pinnedLabel: {
    fontSize: ctType.microLabel.fontSize,
    fontWeight: ctWeight.bold,
    letterSpacing: ctTracking.pinned,
    textTransform: 'uppercase',
    color: ct.accent,
  },
  pinnedPreview: {flex: 1, minWidth: 0, fontSize: 14, color: ct.textSecondary},
  pinnedChevron: {fontSize: ctType.chipCount.fontSize, color: ct.textMuted},
  // ── bottom sheet (⋯ action sheet) ──
  sheetBackdrop: {...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.55)'},
  sheetWrap: {position: 'absolute', left: 10, right: 10, bottom: 14},
  sheetCard: {
    backgroundColor: colors.surface,
    borderWidth: 1, borderColor: colors.border,
    borderRadius: 16,
    overflow: 'hidden',
    marginBottom: 8,
  },
  sheetCancel: {
    backgroundColor: colors.surface,
    borderWidth: 1, borderColor: colors.border,
    borderRadius: 16,
    paddingVertical: 15,
    alignItems: 'center',
  },
  sheetCancelText: {fontSize: 16, color: colors.accent, fontWeight: weight.semibold},
  menuRow: {
    flexDirection: 'row', alignItems: 'center', gap: 13,
    paddingHorizontal: 18, paddingVertical: 15,
    borderBottomWidth: 1, borderBottomColor: colors.border,
  },
  menuRowLast: {borderBottomWidth: 0},
  menuIcon: {fontSize: 16, width: 22, textAlign: 'center'},
  menuLabel: {fontSize: 16, color: colors.textPrimary},
  menuDanger: {color: colors.danger},
  // ── expandable reply thread ──
  commentSection: {
    marginTop: space.sm,
    paddingTop: space.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  noComments: {fontSize: typeScale.label, color: colors.textMuted, marginBottom: space.sm},
  commentComposer: {flexDirection: 'row', alignItems: 'center', gap: space.xs, marginTop: space.xs},
  commentInput: {
    flex: 1,
    backgroundColor: colors.surface,
    borderRadius: radius.pill,
    paddingHorizontal: space.md,
    paddingVertical: 6,
    color: colors.textPrimary,
    fontSize: typeScale.label,
  },
  commentSendBtn: {
    width: 28, height: 28, borderRadius: 14,
    backgroundColor: colors.accent,
    alignItems: 'center', justifyContent: 'center',
  },
  commentSendBtnDisabled: {opacity: 0.4},
  commentSendBtnText: {color: colors.onAccent, fontSize: 14, fontWeight: weight.bold},
});
