/**
 * ChannelPostView — a single broadcast opened full-screen, with its reactions and reply thread.
 *
 * Reached by tapping a broadcast in ChannelView. When replies are enabled (the owner's per-post
 * interaction gate, or the viewer is the owner) it shows the reply composer + thread; otherwise it
 * shows a "replies are turned off" note. Reuses MessageBody / ReactionChips from the shared channel
 * primitives so the post body + reactions render identically to the channel feed.
 *
 * The comment thread is rendered INLINE here (not via the shared CommentThread primitive): the
 * Post-detail spec needs an "Author" badge, a per-comment replies toggle, and Reply / ⋯ controls
 * that the shared primitive does not implement, and that primitive is owned by another stream — so
 * the spec'd layout lives here rather than mutating shared code.
 */
import React, {useEffect, useMemo, useState} from 'react';
import {Alert, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View} from 'react-native';
import {ensureSavedEmbedsLoaded, listSavedEmbeds, type SavedEmbed} from '../savedEmbeds';
import {nip19} from 'nostr-tools';
import type {Event} from 'nostr-tools/pure';
import type {CommentNode} from '../../feed/thread';
import {countComments} from '../../feed/thread';
import type {NostrEventSummary} from '../../ui/NostrLinkPreview';
import type {GradientSpec} from '../../media/gradient';
import {GradientAvatar} from '../../ui/GradientAvatar';
import {decodeNameHeader} from '../../profile/displayName';
import {dirAlign, firstStrongDir, splitParagraphs} from '../../ui/textDirection';
import {colors} from '../../ui/theme';
import {MessageBody, ReactionChips} from './primitives';
import {promotedFeedId} from '../promote';
import {tallyEmojiReactions, type EmojiTally} from '../reactions';

function npubFor(pubkey: string): string {
  try { return nip19.npubEncode(pubkey); } catch { return pubkey; }
}

function shortNpub(npub: string): string {
  return `${npub.slice(0, 12)}…${npub.slice(-4)}`;
}

function relativeTime(ts: number): string {
  const diff = Math.floor(Date.now() / 1000) - ts;
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

export interface ChannelPostViewProps {
  channelName: string;
  message: Event;
  isOwner: boolean;
  /** Whether replies are open on this post (owner's per-post gate, or the viewer owns the channel). */
  repliesEnabled: boolean;
  /** Show the post author header (multi-author / non-public channels only). */
  showAuthor?: boolean;
  onBack: () => void;
  /** Configured reaction emojis + the raw kind-7 events targeting this message (tallied here). */
  reactionEmojis: string[];
  reactionEvents: Event[];
  currentUserPubkey?: string;
  onReact?: (emoji: string) => void;
  /** The reply thread (kind-1111 comments) under this broadcast. */
  thread: CommentNode[];
  onPostComment?: (content: string) => void;
  canModerate?: boolean;
  onModerate?: (id: string, authorPubkey: string, action: 'hide' | 'hideUser') => void;
  getAuthorName?: (pubkey: string) => string | undefined;
  getAuthorGradient?: (pubkey: string) => GradientSpec | undefined;
  onGetEvent?: (id: string) => NostrEventSummary | null;
}

// ── One comment (and, when expanded, its nested replies) ─────────────────────

interface CommentItemProps {
  node: CommentNode;
  /** The post author's pubkey — drives the "Author" badge. */
  postAuthor: string;
  reply?: boolean;
  onLookupEvent?: (id: string) => NostrEventSummary | null;
  canModerate?: boolean;
  onModerate?: (id: string, authorPubkey: string, action: 'hide' | 'hideUser') => void;
  getAuthorName?: (pubkey: string) => string | undefined;
  getAuthorGradient?: (pubkey: string) => GradientSpec | undefined;
}

function Comment({
  node,
  postAuthor,
  reply,
  onLookupEvent,
  canModerate,
  onModerate,
  getAuthorName,
  getAuthorGradient,
}: CommentItemProps): React.JSX.Element {
  const [expanded, setExpanded] = useState(false);
  const pubkey = node.event.pubkey;
  const npub = npubFor(pubkey);
  const name = getAuthorName?.(pubkey)?.trim() || shortNpub(npub);
  const gradient = getAuthorGradient?.(pubkey);
  const isAuthor = pubkey === postAuthor;
  const text = decodeNameHeader(node.event.content).text;
  const childCount = node.children.length;

  const onMenu = (): void => {
    if (!canModerate || !onModerate) return;
    Alert.alert('Comment', undefined, [
      {text: 'Cancel', style: 'cancel'},
      {text: 'Hide comment', style: 'destructive', onPress: () => onModerate(node.event.id, pubkey, 'hide')},
      {text: 'Mute author', style: 'destructive', onPress: () => onModerate(node.event.id, pubkey, 'hideUser')},
    ]);
  };

  const avatarSize = reply ? 26 : 32;

  return (
    <View style={reply ? null : s.commentRow}>
      <View style={s.commentInner}>
        <GradientAvatar gradient={gradient} seed={npub} size={avatarSize} shape="circle" style={s.avatar} />
        <View style={s.commentBody}>
          <View style={s.commentMeta}>
            <Text style={reply ? s.replyName : s.commentName} numberOfLines={1}>{name}</Text>
            {isAuthor && (
              <View style={s.authorBadge}>
                <Text style={s.authorBadgeText}>Author</Text>
              </View>
            )}
            <Text style={s.commentTime}>{relativeTime(node.event.created_at)}</Text>
          </View>
          {/* MessageBody renders the comment text + any embedded reference card. */}
          <View style={s.commentText}>
            <MessageBody content={text} onLookupEvent={onLookupEvent} />
          </View>
          <View style={s.controlsRow}>
            <Text style={s.controlReply}>Reply</Text>
            {!reply && childCount > 0 && (
              <Pressable onPress={() => setExpanded(v => !v)} hitSlop={6}>
                <Text style={s.controlToggle}>
                  {expanded ? '▾' : '▸'} {childCount} {childCount === 1 ? 'reply' : 'replies'}
                </Text>
              </Pressable>
            )}
            <View style={s.controlsSpacer} />
            <Pressable onPress={onMenu} hitSlop={6} accessibilityLabel="comment-more">
              <Text style={s.controlMore}>⋯</Text>
            </Pressable>
          </View>
          {!reply && expanded && childCount > 0 && (
            <View style={s.replies}>
              {node.children.map(child => (
                <Comment
                  key={child.event.id}
                  node={child}
                  postAuthor={postAuthor}
                  reply
                  onLookupEvent={onLookupEvent}
                  canModerate={canModerate}
                  onModerate={onModerate}
                  getAuthorName={getAuthorName}
                  getAuthorGradient={getAuthorGradient}
                />
              ))}
            </View>
          )}
        </View>
      </View>
    </View>
  );
}

// ── Composer: 🔖 embed · pill input · ↑ send ─────────────────────────────────

function PostCommentComposer({
  onSubmit,
  onGetEvent,
}: {
  onSubmit: (content: string) => void;
  onGetEvent?: (id: string) => NostrEventSummary | null;
}): React.JSX.Element {
  const [draft, setDraft] = useState('');
  const [savedOpen, setSavedOpen] = useState(false);
  const [savedVer, setSavedVer] = useState(0);
  useEffect(() => { void ensureSavedEmbedsLoaded().then(() => setSavedVer(v => v + 1)); }, []);
  const saved: SavedEmbed[] = useMemo(() => listSavedEmbeds().slice(), [savedVer, savedOpen]);

  const send = (): void => {
    if (draft.trim()) {
      onSubmit(draft);
      setDraft('');
    }
  };
  // Tap a saved item → append its nostr:nevent reference to the draft (renders as a REFERENCED card).
  const embed = (item: SavedEmbed): void => {
    let uri: string;
    try { uri = `nostr:${nip19.neventEncode({id: item.id, author: item.pubkey})}`; }
    catch { uri = `nostr:${item.id}`; }
    setDraft(prev => (prev.trim() ? `${prev.trimEnd()}\n${uri}` : uri));
    setSavedOpen(false);
  };

  return (
    <View style={s.composer}>
      <Pressable style={s.bookmark} onPress={() => setSavedOpen(true)} accessibilityLabel="embed-saved">
        <Text style={s.bookmarkGlyph}>🔖</Text>
      </Pressable>
      <TextInput
        // Auto-flip the comment field to its FIRST paragraph's direction. RN can't align individual
        // paragraphs differently within one TextInput, so the field follows its first paragraph.
        style={[s.composerInput, dirAlign(firstStrongDir(splitParagraphs(draft)[0] ?? draft))]}
        value={draft}
        onChangeText={setDraft}
        placeholder="Add a comment…"
        placeholderTextColor={colors.textMuted}
        multiline
      />
      <Pressable
        style={[s.send, !draft.trim() && s.sendDisabled]}
        onPress={send}
        disabled={!draft.trim()}
        accessibilityLabel="submit-comment">
        <Text style={s.sendGlyph}>↑</Text>
      </Pressable>

      {/* SAVED · TAP TO EMBED picker — embeds a saved post/comment into the reply. */}
      <Modal visible={savedOpen} transparent animationType="slide" onRequestClose={() => setSavedOpen(false)}>
        <Pressable style={s.sheetBackdrop} onPress={() => setSavedOpen(false)} />
        <View style={s.sheetWrap}>
          <View style={s.savedCard}>
            <View style={s.savedHeader}>
              <Text style={s.savedHeaderLabel}>SAVED · TAP TO EMBED</Text>
              <Text style={s.savedHeaderCount}>{saved.length} saved</Text>
            </View>
            {saved.length === 0 ? (
              <Text style={s.savedEmpty}>Nothing saved yet. Use a post's ⋯ → “Save to embed later”.</Text>
            ) : (
              <ScrollView style={s.savedList}>
                {saved.map(item => {
                  const summary = onGetEvent?.(item.id);
                  const label = item.kind === 1111 ? 'REFERENCED COMMENT' : 'REFERENCED POST';
                  const snippet = decodeNameHeader(summary?.content ?? '').text.replace(/\s+/g, ' ').trim();
                  return (
                    <Pressable key={item.id} style={s.savedRow} onPress={() => embed(item)}>
                      <Text style={s.savedRowLabel}>{label}</Text>
                      <Text style={s.savedRowTitle} numberOfLines={1}>{summary?.name?.trim() || 'Saved post'}</Text>
                      {snippet ? <Text style={s.savedRowSnippet} numberOfLines={2}>{snippet}</Text> : null}
                    </Pressable>
                  );
                })}
              </ScrollView>
            )}
          </View>
          <Pressable style={s.sheetCancel} onPress={() => setSavedOpen(false)}>
            <Text style={s.sheetCancelText}>Done</Text>
          </Pressable>
        </View>
      </Modal>
    </View>
  );
}

export function ChannelPostView({
  channelName,
  message,
  isOwner: _isOwner,
  repliesEnabled,
  showAuthor,
  onBack,
  reactionEmojis,
  reactionEvents,
  currentUserPubkey,
  onReact,
  thread,
  onPostComment,
  canModerate,
  onModerate,
  getAuthorName,
  getAuthorGradient,
  onGetEvent,
}: ChannelPostViewProps): React.JSX.Element {
  const npub = npubFor(message.pubkey);
  const name = getAuthorName?.(message.pubkey)?.trim();
  const gradient = getAuthorGradient?.(message.pubkey);
  const tallies: EmojiTally[] = tallyEmojiReactions(reactionEvents, reactionEmojis, currentUserPubkey);
  // Once a post is ON THE FEED, engagement moves to the feed post — drop the in-channel reaction UI.
  const promoted = promotedFeedId(message) !== undefined;
  const isPinned = message.tags.some(t => t[0] === 'pinned' || (t[0] === 't' && t[1] === 'pinned'));
  const commentCount = countComments(thread);

  return (
    <View style={s.root}>
      <View style={s.backRow}>
        <Pressable onPress={onBack} hitSlop={8}>
          <Text style={s.backText}>‹ {channelName}</Text>
        </Pressable>
      </View>

      <ScrollView style={s.flex} contentContainerStyle={s.content}>
        {/* ── The post ── */}
        <View style={s.post}>
          {isPinned && <Text style={s.pinned}>📌 Pinned</Text>}

          {showAuthor && (
            <View style={s.postHeader}>
              <GradientAvatar gradient={gradient} seed={npub} size={30} shape="circle" style={s.avatar} />
              <View style={s.authorText}>
                {name ? <Text style={s.authorName} numberOfLines={1}>{name}</Text> : null}
                <Text style={s.authorNpub} numberOfLines={1}>{shortNpub(npub)}</Text>
              </View>
            </View>
          )}

          <MessageBody content={message.content} onLookupEvent={onGetEvent} />
          {!promoted && <ReactionChips reactions={tallies} onReact={onReact} />}
          <Text style={s.time}>{relativeTime(message.created_at)}</Text>
        </View>

        {/* ── Replies-off notice / Comments ── */}
        {!repliesEnabled ? (
          <Text style={s.repliesOff}>🔕 Replies are turned off for this post.</Text>
        ) : (
          <View style={s.commentsSection}>
            <View style={s.commentsHeader}>
              <Text style={s.commentsLabel}>COMMENTS</Text>
              <Text style={s.commentsCount}>{commentCount}</Text>
              <View style={s.commentsRule} />
            </View>
            {thread.length > 0 ? (
              thread.map(node => (
                <Comment
                  key={node.event.id}
                  node={node}
                  postAuthor={message.pubkey}
                  onLookupEvent={onGetEvent}
                  canModerate={canModerate}
                  onModerate={onModerate}
                  getAuthorName={getAuthorName}
                  getAuthorGradient={getAuthorGradient}
                />
              ))
            ) : (
              <Text style={s.noReplies}>No replies yet.</Text>
            )}
          </View>
        )}
      </ScrollView>

      {repliesEnabled && onPostComment && <PostCommentComposer onSubmit={onPostComment} onGetEvent={onGetEvent} />}
    </View>
  );
}

const s = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  flex: {flex: 1},
  content: {paddingBottom: 24},

  // Back link
  backRow: {borderBottomWidth: 1, borderBottomColor: colors.border},
  backText: {color: colors.accent, fontSize: 14, fontWeight: '600', paddingHorizontal: 12, paddingTop: 9, paddingBottom: 8},

  // The post
  post: {paddingHorizontal: 16, paddingVertical: 15, borderBottomWidth: 1, borderBottomColor: colors.border},
  pinned: {fontSize: 11, fontWeight: '700', letterSpacing: 0.55, textTransform: 'uppercase', color: colors.accent, marginBottom: 10},
  postHeader: {flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 11},
  avatar: {flexShrink: 0},
  authorText: {flexShrink: 1, minWidth: 0},
  authorName: {color: colors.textPrimary, fontSize: 13.5, fontWeight: '600', lineHeight: 16},
  authorNpub: {color: colors.link, fontSize: 11, fontFamily: 'monospace', lineHeight: 14},
  time: {color: colors.textMuted, fontSize: 11.5, marginTop: 11},

  // Replies-off
  repliesOff: {color: colors.textMuted, fontSize: 13, textAlign: 'center', paddingVertical: 18, paddingHorizontal: 16},

  // Comments section
  commentsSection: {paddingHorizontal: 16, paddingBottom: 14},
  commentsHeader: {flexDirection: 'row', alignItems: 'center', gap: 11, paddingTop: 14, paddingBottom: 6},
  commentsLabel: {fontSize: 11, color: colors.textMuted, fontWeight: '700', letterSpacing: 0.85, textTransform: 'uppercase'},
  commentsCount: {fontSize: 11, color: colors.textMuted, fontWeight: '700'},
  commentsRule: {flex: 1, height: 1, backgroundColor: colors.border},
  noReplies: {color: colors.textMuted, fontSize: 15, paddingTop: 13},

  // A comment
  commentRow: {borderTopWidth: 1, borderTopColor: colors.border, paddingVertical: 13},
  commentInner: {flexDirection: 'row', gap: 11, alignItems: 'flex-start'},
  commentBody: {flex: 1, minWidth: 0},
  commentMeta: {flexDirection: 'row', alignItems: 'center', gap: 8},
  commentName: {fontSize: 14, fontWeight: '600', color: colors.textPrimary, flexShrink: 1},
  replyName: {fontSize: 13, fontWeight: '600', color: colors.textPrimary, flexShrink: 1},
  authorBadge: {backgroundColor: colors.accentSoft, borderRadius: 4, paddingVertical: 2, paddingHorizontal: 6},
  authorBadgeText: {fontSize: 10, fontWeight: '700', letterSpacing: 0.4, textTransform: 'uppercase', color: colors.accent},
  commentTime: {fontSize: 12, color: colors.textMuted},
  commentText: {marginTop: 4},

  // Controls row (Reply · ▸/▾ N replies · ⋯)
  controlsRow: {flexDirection: 'row', alignItems: 'center', gap: 16, marginTop: 9},
  controlReply: {fontSize: 13, color: colors.accent},
  controlToggle: {fontSize: 13, color: colors.textSecondary, fontWeight: '600'},
  controlsSpacer: {flex: 1},
  controlMore: {fontSize: 16, color: colors.textMuted, lineHeight: 16, paddingHorizontal: 2},

  // Nested replies (left rule)
  replies: {marginTop: 12, paddingLeft: 14, borderLeftWidth: 2, borderLeftColor: colors.border, gap: 13},

  // Composer
  composer: {flexDirection: 'row', alignItems: 'center', gap: 8, padding: 8, borderTopWidth: 1, borderTopColor: colors.border, backgroundColor: colors.bg},
  bookmark: {width: 36, height: 36, borderRadius: 18, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.borderLight, alignItems: 'center', justifyContent: 'center'},
  bookmarkGlyph: {fontSize: 16},
  // ── saved-embed picker (two cards over a scrim, 16px radius) ──
  sheetBackdrop: {...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.55)'},
  sheetWrap: {position: 'absolute', left: 10, right: 10, bottom: 14},
  savedCard: {maxHeight: '70%', backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 16, overflow: 'hidden', marginBottom: 8},
  savedHeader: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.border},
  savedHeaderLabel: {fontSize: 11, fontWeight: '700', color: colors.textMuted, letterSpacing: 0.6},
  savedHeaderCount: {fontSize: 11, fontWeight: '700', color: colors.textMuted},
  savedEmpty: {color: colors.textMuted, fontSize: 14, padding: 18, textAlign: 'center'},
  savedList: {maxHeight: 320},
  savedRow: {paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.border},
  savedRowLabel: {fontSize: 10, fontWeight: '700', color: colors.accent, letterSpacing: 0.4, marginBottom: 3},
  savedRowTitle: {fontSize: 15, color: colors.textPrimary, fontWeight: '600'},
  savedRowSnippet: {fontSize: 13, color: colors.textSecondary, marginTop: 2},
  sheetCancel: {backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 16, paddingVertical: 15, alignItems: 'center'},
  sheetCancelText: {fontSize: 16, color: colors.accent, fontWeight: '600'},
  composerInput: {flex: 1, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 9, color: colors.textPrimary, fontSize: 15, maxHeight: 100},
  send: {width: 36, height: 36, borderRadius: 18, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center'},
  sendDisabled: {opacity: 0.4},
  sendGlyph: {color: colors.onAccent, fontSize: 18, fontWeight: '700', lineHeight: 20},
});
