/**
 * ChannelView — channel header + broadcast messages + owner composer.
 * Messages use RichText (bold/italic/links), show link bubbles, Nostr link previews,
 * and an expandable NIP-22 comment thread under each message.
 * A ↓ "return to latest" button appears when the user scrolls up.
 */
import React, {useEffect, useMemo, useRef, useState} from 'react';
import {
  Alert,
  Clipboard,
  FlatList,
  Modal,
  NativeScrollEvent,
  NativeSyntheticEvent,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {chMuteId, isSourceMuted, toggleMute} from '../../notifications/notifications';
import type {Event} from 'nostr-tools/pure';
import type {Channel} from '../channels';
import type {SendStatus} from '../../nostr/outbox';
import type {CommentNode} from '../../feed/thread';
import {SafeWebView} from '../../ui/SafeWebView';
import {RichText} from '../../feed/components/RichText';
import {JumpButton} from '../../ui/JumpButton';
import {SendProgress} from '../../feed/components/SendProgress';
import {FormatToolbar} from '../../feed/components/FormatToolbar';
import {NostrLinkPreview, decodeNostrUri, type NostrEventSummary} from '../../ui/NostrLinkPreview';
import {LinkChip} from '../../ui/LinkChip';
import {GradientAvatar} from '../../ui/GradientAvatar';
import {decodeNameHeader} from '../../profile/displayName';
import type {GradientSpec} from '../../media/gradient';
import type {PostInteractions} from '../interactions';
import {nip19} from 'nostr-tools';
import {colors, space, radius, type as typeScale, weight} from '../../ui/theme';

function relTimeShort(ts: number): string {
  const diff = Math.floor(Date.now() / 1000) - ts;
  if (diff < 60) return 'now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h`;
  return `${Math.floor(diff / 86400)}d`;
}

export interface ChannelViewProps {
  channel: Channel;
  messages: Event[];
  isOwner: boolean;
  currentUserPubkey?: string;
  /** Whether the viewer subscribes to this channel (NIP-51). Undefined hides the toggle. */
  subscribed?: boolean;
  onSubscribe?: () => void;
  onUnsubscribe?: () => void;
  onBroadcast: (text: string) => void;
  onOpenDetail?: () => void;
  sendStatus?: ReadonlyMap<string, SendStatus>;
  onRetry?: (eventId: string) => void;
  onCancel?: (eventId: string) => void;
  onGetEvent?: (id: string) => NostrEventSummary | null;
  onGetChannelThread?: (messageId: string) => CommentNode[];
  onPostChannelComment?: (messageId: string, messagePubkey: string, messageKind: number, content: string) => void;
  /** Whether the viewer may moderate this channel's content (the channel owner — sovereign over
   * their own channel). Community moderators have NO authority inside a user's channel. */
  canModerate?: boolean;
  /** Channel-owner action: hide a message or comment within the owner's channel. */
  onModerate?: (id: string, authorPubkey: string, action: 'hide' | 'hideUser') => void;
  /** Resolve a message author's display name (shown above their npub when known). */
  getAuthorName?: (pubkey: string) => string | undefined;
  /** Resolve a message author's identity gradient (else derived from their npub). */
  getAuthorGradient?: (pubkey: string) => import('../../media/gradient').GradientSpec | undefined;
  /** Current per-message interaction state (comments/reactions open?). Defaults to both closed. */
  getMessageInteractions?: (messageId: string) => PostInteractions;
  /** Owner action: open/close comments & reactions on a specific broadcast message. */
  onSetMessageInteractions?: (messageId: string, perm: PostInteractions) => void;
  /** Audience action: react to a message (when reactions are open). */
  onReactToMessage?: (messageId: string, messagePubkey: string) => void;
}

function relativeTime(ts: number): string {
  const diff = Math.floor(Date.now() / 1000) - ts;
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

const CONTENT_RE = /nostr:(?:nevent1|note1)[a-z0-9]+|https?:\/\/[^\s]+/g;

/** A user's npub (gradient seed) from their hex pubkey; falls back to the hex on failure. */
function npubFor(pubkey: string): string {
  try {
    return nip19.npubEncode(pubkey);
  } catch {
    return pubkey;
  }
}

function extractDomain(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./, ''); }
  catch { return url.slice(0, 30); }
}

type ContentPart =
  | {type: 'text'; value: string}
  | {type: 'link'; url: string}
  | {type: 'nostr'; uri: string};

function splitContent(text: string): ContentPart[] {
  const parts: ContentPart[] = [];
  let last = 0;
  for (const match of text.matchAll(CONTENT_RE)) {
    if (match.index! > last) parts.push({type: 'text', value: text.slice(last, match.index)});
    const m = match[0];
    if (m.startsWith('nostr:')) {
      parts.push({type: 'nostr', uri: m});
    } else {
      parts.push({type: 'link', url: m});
    }
    last = match.index! + m.length;
  }
  if (last < text.length) parts.push({type: 'text', value: text.slice(last)});
  return parts;
}

function MessageBody({
  content,
  onLookupEvent,
}: {
  content: string;
  onLookupEvent?: (id: string) => NostrEventSummary | null;
}): React.JSX.Element {
  // Strip the relay-blind identity headers so they never render as message text.
  const parts = splitContent(decodeNameHeader(content).text);
  const textOnly = parts.filter(p => p.type === 'text').map(p => (p.type === 'text' ? p.value : '')).join('');
  const httpLinks = parts.filter(p => p.type === 'link');
  const nostrLinks = parts.filter(p => p.type === 'nostr');

  return (
    <View>
      <RichText content={textOnly} style={s.messageText} />
      {httpLinks.map((p, i) => (p.type === 'link' ? <LinkChip key={i} url={p.url} /> : null))}
      {nostrLinks.map((p, i) =>
        p.type === 'nostr' ? (
          <NostrLinkPreview
            key={i}
            uri={p.uri}
            onLookup={id => onLookupEvent ? onLookupEvent(id) : null}
          />
        ) : null
      )}
    </View>
  );
}

function CommentThread({
  nodes,
  depth = 0,
  canModerate,
  onModerate,
  getAuthorName,
  getAuthorGradient,
}: {
  nodes: CommentNode[];
  depth?: number;
  canModerate?: boolean;
  onModerate?: (id: string, authorPubkey: string, action: 'hide' | 'hideUser') => void;
  getAuthorName?: (pubkey: string) => string | undefined;
  getAuthorGradient?: (pubkey: string) => GradientSpec | undefined;
}): React.JSX.Element {
  return (
    <>
      {nodes.map(node => {
        const npub = npubFor(node.event.pubkey);
        const name = getAuthorName?.(node.event.pubkey)?.trim();
        const gradient = getAuthorGradient?.(node.event.pubkey);
        const body = decodeNameHeader(node.event.content).text;
        return (
          <View key={node.event.id} style={[s.commentNode, {marginLeft: depth * 20}]}>
            <View style={s.commentRow}>
              <GradientAvatar gradient={gradient} seed={npub} size={32} radius={radius.sm} />
              <View style={s.commentBodyWrap}>
                <View style={s.commentAuthorRow}>
                  {name ? (
                    <Text style={s.commentAuthorName} numberOfLines={1}>{name}</Text>
                  ) : null}
                  <Text style={s.commentAuthorNpub} numberOfLines={1}>
                    {`${npub.slice(0, 10)}…${npub.slice(-4)}`}
                  </Text>
                  <Text style={s.commentTime}>{relTimeShort(node.event.created_at)}</Text>
                </View>
                <Text style={s.commentContent}>{body}</Text>
              </View>
            </View>
            {canModerate && onModerate && (
              <View style={s.commentModRow}>
                <Pressable
                  onPress={() =>
                    Alert.alert('Hide this comment?', 'It will be removed from your channel and logged.', [
                      {text: 'Cancel', style: 'cancel'},
                      {text: 'Hide', style: 'destructive', onPress: () => onModerate(node.event.id, node.event.pubkey, 'hide')},
                    ])
                  }>
                  <Text style={s.commentModAction}>Hide</Text>
                </Pressable>
              </View>
            )}
            {node.children.length > 0 && (
              <CommentThread
                nodes={node.children}
                depth={depth + 1}
                canModerate={canModerate}
                onModerate={onModerate}
                getAuthorName={getAuthorName}
                getAuthorGradient={getAuthorGradient}
              />
            )}
          </View>
        );
      })}
    </>
  );
}

interface MessageItemProps {
  event: Event;
  status?: SendStatus;
  /** Comment count from the parent's single bulk pass (avoids a per-message store scan). */
  commentCount: number;
  onRetry?: () => void;
  onCancel?: () => void;
  onLookupEvent?: (id: string) => NostrEventSummary | null;
  onGetChannelThread?: (messageId: string) => CommentNode[];
  onPostChannelComment?: (messageId: string, messagePubkey: string, messageKind: number, content: string) => void;
  canModerate?: boolean;
  onModerate?: (id: string, authorPubkey: string, action: 'hide' | 'hideUser') => void;
  authorName?: string;
  authorGradient?: GradientSpec;
  getCommentAuthorName?: (pubkey: string) => string | undefined;
  getCommentAuthorGradient?: (pubkey: string) => GradientSpec | undefined;
  /** Whether the viewer owns this channel (may toggle interactions & always compose). */
  isOwner?: boolean;
  /** Per-message interaction state. Both closed by default. */
  interactions: PostInteractions;
  /** Owner toggle of comments/reactions for this message. */
  onSetInteractions?: (perm: PostInteractions) => void;
  /** Audience reaction to this message. */
  onReact?: () => void;
}

const MessageItem = React.memo(function MessageItem({
  event,
  status,
  commentCount,
  onRetry,
  onCancel,
  onLookupEvent,
  onGetChannelThread,
  onPostChannelComment,
  canModerate,
  onModerate,
  authorName,
  authorGradient,
  getCommentAuthorName,
  getCommentAuthorGradient,
  isOwner,
  interactions,
  onSetInteractions,
  onReact,
}: MessageItemProps): React.JSX.Element {
  const [expanded, setExpanded] = useState(false);
  const [commentDraft, setCommentDraft] = useState('');
  // Fetch the full thread (a kind-1111 store scan) ONLY while expanded — a collapsed message never
  // scans. The count badge uses the bulk `commentCount` prop computed once by the parent.
  const fullThread = useMemo(
    () => (expanded && onGetChannelThread ? onGetChannelThread(event.id) : null),
    [expanded, event.id, onGetChannelThread],
  );

  const submitComment = (): void => {
    if (commentDraft.trim() && onPostChannelComment) {
      onPostChannelComment(event.id, event.pubkey, event.kind, commentDraft.trim());
      setCommentDraft('');
    }
  };

  const npub = npubFor(event.pubkey);
  const name = authorName?.trim();

  return (
    <View style={s.message}>
      <View style={s.msgHeader}>
        <GradientAvatar gradient={authorGradient} seed={npub} size={28} />
        <View style={s.authorText}>
          {name ? <Text style={s.authorName} numberOfLines={1}>{name}</Text> : null}
          <Text style={s.author} numberOfLines={1}>{`${npub.slice(0, 12)}…${npub.slice(-4)}`}</Text>
        </View>
      </View>
      <MessageBody content={event.content} onLookupEvent={onLookupEvent} />
      <View style={s.metaRow}>
        <Text style={s.timestamp}>{relativeTime(event.created_at)}</Text>
        <View style={s.metaRight}>
          {(interactions.reactions || isOwner) && onReact && (
            <Pressable onPress={onReact} hitSlop={8} accessibilityLabel="react">
              <Text style={s.reactBtn}>♥</Text>
            </Pressable>
          )}
          {isOwner && onSetInteractions && (
            <>
              <Pressable
                hitSlop={8}
                onPress={() => onSetInteractions({...interactions, comments: !interactions.comments})}>
                <Text style={[s.interToggle, interactions.comments && s.interToggleOn]}>
                  {interactions.comments ? 'Comments On' : 'Comments Off'}
                </Text>
              </Pressable>
              <Pressable
                hitSlop={8}
                onPress={() => onSetInteractions({...interactions, reactions: !interactions.reactions})}>
                <Text style={[s.interToggle, interactions.reactions && s.interToggleOn]}>
                  {interactions.reactions ? 'Reactions On' : 'Reactions Off'}
                </Text>
              </Pressable>
            </>
          )}
          {onGetChannelThread && (
            <Pressable onPress={() => setExpanded(e => !e)} hitSlop={8}>
              <Text style={s.commentToggle}>
                {expanded ? '▲ comments' : `💬 ${commentCount > 0 ? commentCount : 'reply'}`}
              </Text>
            </Pressable>
          )}
          <SendProgress status={status} onRetry={onRetry} onCancel={onCancel} size={14} />
          {canModerate && onModerate && (
            <Pressable
              hitSlop={8}
              onPress={() =>
                Alert.alert('Hide this message?', 'It will be removed from your channel and logged.', [
                  {text: 'Cancel', style: 'cancel'},
                  {text: 'Hide', style: 'destructive', onPress: () => onModerate(event.id, event.pubkey, 'hide')},
                ])
              }>
              <Text style={s.msgModAction}>Hide</Text>
            </Pressable>
          )}
        </View>
      </View>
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
          {onPostChannelComment && (interactions.comments || isOwner) && (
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
    </View>
  );
// Skip re-render unless this message's own rendered data changed. Callbacks are ignored (stable
// parent delegates); this lets the channel list stay still during relay sync.
}, (prev, next) => {
  const a = prev.authorGradient;
  const b = next.authorGradient;
  const gradSame =
    (!a && !b) ||
    (!!a && !!b && a.type === b.type && a.angle === b.angle &&
      a.stops.length === b.stops.length && a.stops.every((s, i) => s === b.stops[i]));
  return (
    prev.event.id === next.event.id &&
    prev.status === next.status &&
    prev.commentCount === next.commentCount &&
    prev.canModerate === next.canModerate &&
    prev.authorName === next.authorName &&
    prev.isOwner === next.isOwner &&
    prev.interactions.comments === next.interactions.comments &&
    prev.interactions.reactions === next.interactions.reactions &&
    gradSame
  );
});

export function ChannelView({
  channel,
  messages,
  isOwner,
  subscribed,
  onSubscribe,
  onUnsubscribe,
  onBroadcast,
  onOpenDetail,
  sendStatus,
  onRetry,
  onCancel,
  onGetEvent,
  onGetChannelThread,
  onPostChannelComment,
  canModerate,
  onModerate,
  getAuthorName,
  getAuthorGradient,
  getMessageInteractions,
  onSetMessageInteractions,
  onReactToMessage,
}: ChannelViewProps): React.JSX.Element {
  const [draft, setDraft] = useState('');
  const [selection, setSelection] = useState({start: 0, end: 0});
  const listRef = useRef<FlatList<Event>>(null);
  const [showJump, setShowJump] = useState(false);
  const [muted, setMuted] = useState(false);
  const muteId = chMuteId(channel.id);

  useEffect(() => {
    void isSourceMuted(muteId).then(setMuted);
  }, [muteId]);

  const handleMuteToggle = (): void => {
    void toggleMute(muteId).then(newMuted => {
      setMuted(newMuted);
      Alert.alert(newMuted ? 'Notifications muted' : 'Notifications unmuted');
    });
  };

  const [initialScrollDone, setInitialScrollDone] = useState(false);

  // Comment counts for every message in one memoised pass, so each MessageItem renders from a plain
  // number prop instead of scanning the store itself. Recomputes only when the message set or the
  // app snapshot changes (onGetChannelThread identity changes once per snapshot), not on local
  // re-renders (typing, expand/collapse).
  const commentCounts = useMemo(() => {
    const counts = new Map<string, number>();
    if (onGetChannelThread) {
      for (const m of messages) counts.set(m.id, onGetChannelThread(m.id)?.length ?? 0);
    }
    return counts;
  }, [messages, onGetChannelThread]);

  const send = (): void => {
    if (draft.trim()) {
      onBroadcast(draft);
      setDraft('');
    }
  };

  // Wrap the current selection (or caret) with a Markdown marker for the format toolbar.
  const wrapSelection = (left: string, right: string = left): void => {
    const {start, end} = selection;
    setDraft(prev => {
      const sIdx = Math.max(0, Math.min(start, prev.length));
      const eIdx = Math.max(sIdx, Math.min(end, prev.length));
      const sel = prev.slice(sIdx, eIdx);
      return `${prev.slice(0, sIdx)}${left}${sel}${right}${prev.slice(eIdx)}`;
    });
  };

  const hasSelection = selection.end > selection.start;

  const handleScroll = (e: NativeSyntheticEvent<NativeScrollEvent>): void => {
    if (!initialScrollDone) return;
    const {contentOffset, contentSize, layoutMeasurement} = e.nativeEvent;
    const distFromBottom = contentSize.height - contentOffset.y - layoutMeasurement.height;
    const shouldShow = distFromBottom > 300;
    setShowJump(prev => (prev === shouldShow ? prev : shouldShow));
  };

  const scrollToLatest = (): void => {
    listRef.current?.scrollToEnd({animated: true});
  };

  return (
    <View style={s.root}>
      <View style={s.headerRow}>
        <Pressable style={s.headerBody} onPress={onOpenDetail} hitSlop={6}>
          <GradientAvatar gradient={channel.gradient} seed={channel.id} size={44} radius={radius.md} />
          <View style={s.headerText}>
            <Text style={s.name} numberOfLines={1}>{channel.name}</Text>
            <Text style={s.headerHint} numberOfLines={1}>
              {channel.about ? `${channel.about} ›` : 'Channel · tap for details ›'}
            </Text>
            {isOwner && (
              <View style={s.roleChip}><Text style={s.roleChipText}>Owner</Text></View>
            )}
          </View>
        </Pressable>
        {!isOwner && (onSubscribe || onUnsubscribe) && (
          <Pressable
            style={[s.subBtn, subscribed && s.subBtnActive]}
            hitSlop={6}
            onPress={() => (subscribed ? onUnsubscribe?.() : onSubscribe?.())}>
            <Text style={[s.subBtnText, subscribed && s.subBtnTextActive]}>
              {subscribed ? '✓' : '+ Sub'}
            </Text>
          </Pressable>
        )}
        <Pressable onPress={handleMuteToggle} hitSlop={8}>
          <Text style={s.muteBtn}>{muted ? '🔕' : '🔔'}</Text>
        </Pressable>
      </View>

      {messages.length === 0 ? (
        <View style={s.empty}>
          <Text style={s.emptyText}>No broadcasts yet.</Text>
        </View>
      ) : (
        <View style={s.feedWrap}>
          <FlatList
            ref={listRef}
            data={messages}
            keyExtractor={m => m.id}
            contentContainerStyle={s.list}
            onScroll={handleScroll}
            scrollEventThrottle={100}
            maxToRenderPerBatch={6}
            windowSize={11}
            initialNumToRender={10}
            onContentSizeChange={() => {
              listRef.current?.scrollToEnd({animated: false});
              setInitialScrollDone(true);
            }}
            renderItem={({item}) => (
              <MessageItem
                event={item}
                status={sendStatus?.get(item.id)}
                commentCount={commentCounts.get(item.id) ?? 0}
                onRetry={onRetry ? () => onRetry(item.id) : undefined}
                onCancel={onCancel ? () => onCancel(item.id) : undefined}
                onLookupEvent={onGetEvent}
                onGetChannelThread={onGetChannelThread}
                onPostChannelComment={onPostChannelComment}
                canModerate={canModerate}
                onModerate={onModerate}
                authorName={getAuthorName?.(item.pubkey)}
                authorGradient={getAuthorGradient?.(item.pubkey)}
                getCommentAuthorName={getAuthorName}
                getCommentAuthorGradient={getAuthorGradient}
                isOwner={isOwner}
                interactions={getMessageInteractions?.(item.id) ?? {comments: false, reactions: false}}
                onSetInteractions={
                  onSetMessageInteractions ? perm => onSetMessageInteractions(item.id, perm) : undefined
                }
                onReact={onReactToMessage ? () => onReactToMessage(item.id, item.pubkey) : undefined}
              />
            )}
          />
          <JumpButton visible={showJump} direction="down" onPress={scrollToLatest} />
        </View>
      )}

      {isOwner && (
        <>
          {hasSelection && (
            <FormatToolbar
              onBold={() => wrapSelection('**')}
              onItalic={() => wrapSelection('_')}
              onUnderline={() => wrapSelection('__')}
              onHeading={() => wrapSelection('## ', '')}
              onCode={() => wrapSelection('`')}
            />
          )}
          <View style={s.composer}>
            <TextInput
              style={s.input}
              value={draft}
              onChangeText={setDraft}
              onSelectionChange={e => setSelection(e.nativeEvent.selection)}
              placeholder="Broadcast a message… (select text to format)"
              placeholderTextColor={colors.textMuted}
              multiline
              blurOnSubmit={false}
            />
            <Pressable style={s.sendBtn} onPress={send} accessibilityLabel="broadcast">
              <Text style={s.sendBtnText}>↑</Text>
            </Pressable>
          </View>
        </>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  headerRow: {
    flexDirection: 'row', alignItems: 'center',
    paddingHorizontal: space.md, paddingVertical: 12,
    borderBottomColor: colors.border, borderBottomWidth: 1, gap: 12,
  },
  headerBody: {flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12},
  headerText: {flex: 1, minWidth: 0},
  name: {color: colors.textPrimary, fontSize: 16, fontWeight: weight.semibold},
  headerHint: {color: colors.textMuted, fontSize: 13, marginTop: 2},
  roleChip: {
    backgroundColor: colors.tagBg, borderRadius: radius.pill,
    paddingHorizontal: 8, paddingVertical: 3, marginTop: 3, alignSelf: 'flex-start',
  },
  roleChipText: {color: colors.accent, fontSize: 11, fontWeight: weight.bold},
  muteBtn: {fontSize: 18},
  subBtn: {borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: 6, borderWidth: 1, borderColor: colors.accent},
  subBtnActive: {backgroundColor: colors.accent, borderColor: colors.accent},
  subBtnText: {fontSize: 13, color: colors.accent, fontWeight: weight.semibold},
  subBtnTextActive: {color: colors.onAccent},
  feedWrap: {flex: 1},
  list: {paddingBottom: space.lg},
  empty: {flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xl},
  emptyText: {color: colors.textSecondary, fontSize: typeScale.label},
  message: {
    marginHorizontal: 14,
    marginTop: 6,
    paddingHorizontal: 14,
    paddingVertical: 12,
    backgroundColor: colors.surface,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
  },
  msgHeader: {flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 8},
  authorText: {flexShrink: 1, minWidth: 0},
  authorName: {color: colors.textPrimary, fontSize: 14, fontWeight: weight.semibold},
  author: {color: colors.link, fontSize: 13, fontFamily: 'monospace'},
  messageText: {color: colors.textPrimary, fontSize: 14.5, lineHeight: 22},
  metaRow: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 4},
  metaRight: {flexDirection: 'row', alignItems: 'center', gap: space.sm},
  timestamp: {fontSize: typeScale.micro, color: colors.textMuted},
  commentToggle: {fontSize: typeScale.caption, color: colors.accent},
  reactBtn: {fontSize: typeScale.caption, color: colors.accent},
  interToggle: {fontSize: typeScale.micro, color: colors.textMuted, fontWeight: weight.semibold},
  interToggleOn: {color: colors.accent},
  commentSection: {
    marginTop: space.sm,
    paddingTop: space.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  commentNode: {
    marginTop: space.sm,
    marginLeft: space.xs,
  },
  commentRow: {flexDirection: 'row', gap: space.sm, alignItems: 'flex-start'},
  commentBodyWrap: {flex: 1, minWidth: 0},
  commentAuthorRow: {flexDirection: 'row', alignItems: 'center', gap: space.xs, marginBottom: 3, flexWrap: 'nowrap'},
  commentAuthorName: {fontSize: typeScale.caption, color: colors.textPrimary, fontWeight: weight.semibold, flexShrink: 1},
  commentAuthorNpub: {fontSize: typeScale.micro, color: colors.textMuted, fontFamily: 'monospace', flexShrink: 1},
  commentTime: {fontSize: typeScale.micro, color: colors.textMuted},
  commentContent: {fontSize: typeScale.body, color: colors.textPrimary, lineHeight: 22},
  commentModRow: {flexDirection: 'row', gap: space.md, marginTop: 4, marginLeft: 40},
  commentModAction: {fontSize: typeScale.micro, color: colors.danger},
  msgModAction: {fontSize: typeScale.caption, color: colors.danger},
  noComments: {fontSize: typeScale.label, color: colors.textMuted, marginBottom: space.sm},
  commentComposer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    marginTop: space.xs,
  },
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
  linkRow: {flexDirection: 'row', flexWrap: 'wrap', gap: space.xs, marginTop: space.sm},
  linkBubble: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surfaceAlt,
    borderRadius: radius.md,
    paddingHorizontal: space.md,
    paddingVertical: 6,
    borderWidth: 1,
    borderColor: colors.borderLight,
  },
  linkBubbleText: {color: colors.link, fontSize: typeScale.caption, fontWeight: weight.semibold},
  dialogOverlay: {flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'center', alignItems: 'center'},
  dialog: {backgroundColor: colors.surface, borderRadius: radius.lg, padding: space.lg, width: '85%', gap: space.md},
  dialogLabel: {fontSize: typeScale.caption, color: colors.textMuted, fontWeight: weight.semibold, letterSpacing: 0.5},
  dialogUrl: {fontSize: typeScale.label, color: colors.textPrimary, lineHeight: 20},
  dialogActions: {flexDirection: 'row', gap: space.sm, justifyContent: 'flex-end'},
  dialogCopy: {backgroundColor: colors.surfaceAlt, borderRadius: radius.sm, paddingHorizontal: space.lg, paddingVertical: space.sm},
  dialogCopyText: {color: colors.textPrimary, fontSize: typeScale.label, fontWeight: weight.semibold},
  dialogClose: {backgroundColor: colors.surfaceAlt, borderRadius: radius.sm, paddingHorizontal: space.lg, paddingVertical: space.sm},
  dialogCloseText: {color: colors.textSecondary, fontSize: typeScale.label},
  dialogOpen: {backgroundColor: colors.accent, borderRadius: radius.sm, paddingHorizontal: space.lg, paddingVertical: space.sm},
  dialogOpenText: {color: colors.onAccent, fontSize: typeScale.label, fontWeight: weight.bold},
  composer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    padding: space.sm,
    gap: space.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  input: {
    flex: 1,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    paddingHorizontal: space.md,
    paddingTop: space.sm,
    paddingBottom: space.sm,
    color: colors.textPrimary,
    fontSize: typeScale.body,
    maxHeight: 140,
  },
  sendBtn: {
    width: 36, height: 36, borderRadius: 18,
    backgroundColor: colors.accent,
    alignItems: 'center', justifyContent: 'center',
  },
  sendBtnText: {color: colors.onAccent, fontSize: 18, fontWeight: weight.bold},
});
