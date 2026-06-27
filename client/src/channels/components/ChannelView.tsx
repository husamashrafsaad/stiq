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
import {colors, space, radius, type as typeScale, weight} from '../../ui/theme';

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
  /** Whether the viewer is a community moderator (gates global hide actions). */
  isModerator?: boolean;
  /** Moderator action on a channel message or its comment. */
  onModerate?: (id: string, authorPubkey: string, action: 'hide' | 'hideUser') => void;
}

function relativeTime(ts: number): string {
  const diff = Math.floor(Date.now() / 1000) - ts;
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

const CONTENT_RE = /nostr:(?:nevent1|note1)[a-z0-9]+|https?:\/\/[^\s]+/g;

const AVATAR_COLORS = ['#3b82f6', '#8b5cf6', '#ec4899', '#f59e0b', '#10b981', '#06b6d4', '#ef4444'];

/** Deterministic avatar color from a pubkey, so each author has a stable identity color. */
function pubkeyColor(pubkey: string): string {
  let hash = 0;
  for (let i = 0; i < pubkey.length; i++) hash = (hash * 31 + pubkey.charCodeAt(i)) | 0;
  return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length]!;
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
  const parts = splitContent(content);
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
  isModerator,
  onModerate,
}: {
  nodes: CommentNode[];
  depth?: number;
  isModerator?: boolean;
  onModerate?: (id: string, authorPubkey: string, action: 'hide' | 'hideUser') => void;
}): React.JSX.Element {
  return (
    <>
      {nodes.map(node => (
        <View key={node.event.id} style={[s.commentNode, {marginLeft: depth * 12}]}>
          <Text style={s.commentContent}>{node.event.content}</Text>
          {isModerator && onModerate && (
            <View style={s.commentModRow}>
              <Pressable
                onPress={() =>
                  Alert.alert('Hide this comment?', 'It will be hidden community-wide and logged.', [
                    {text: 'Cancel', style: 'cancel'},
                    {text: 'Hide', style: 'destructive', onPress: () => onModerate(node.event.id, node.event.pubkey, 'hide')},
                  ])
                }>
                <Text style={s.commentModAction}>Mod: Hide</Text>
              </Pressable>
              <Pressable
                onPress={() =>
                  Alert.alert('Hide this user?', 'All of their content will be hidden community-wide.', [
                    {text: 'Cancel', style: 'cancel'},
                    {text: 'Hide user', style: 'destructive', onPress: () => onModerate(node.event.id, node.event.pubkey, 'hideUser')},
                  ])
                }>
                <Text style={s.commentModAction}>Mod: Hide user</Text>
              </Pressable>
            </View>
          )}
          {node.children.length > 0 && (
            <CommentThread nodes={node.children} depth={depth + 1} isModerator={isModerator} onModerate={onModerate} />
          )}
        </View>
      ))}
    </>
  );
}

function MessageItem({
  event,
  status,
  onRetry,
  onCancel,
  onLookupEvent,
  onGetChannelThread,
  onPostChannelComment,
  isModerator,
  onModerate,
}: {
  event: Event;
  status?: SendStatus;
  onRetry?: () => void;
  onCancel?: () => void;
  onLookupEvent?: (id: string) => NostrEventSummary | null;
  onGetChannelThread?: (messageId: string) => CommentNode[];
  onPostChannelComment?: (messageId: string, messagePubkey: string, messageKind: number, content: string) => void;
  isModerator?: boolean;
  onModerate?: (id: string, authorPubkey: string, action: 'hide' | 'hideUser') => void;
}): React.JSX.Element {
  const [expanded, setExpanded] = useState(false);
  const [commentDraft, setCommentDraft] = useState('');
  // Memoize the per-message thread query (a full kind-1111 store scan). Keyed on the event id and
  // the lookup fn, whose identity changes once per app snapshot — so the count refreshes when app
  // data changes but NOT on local re-renders (composer keystrokes, expand/collapse), which keep the
  // same prop identity and reuse the cached result. Both the displayed thread and the count badge
  // derive from this single value.
  const fullThread = useMemo(
    () => (onGetChannelThread ? onGetChannelThread(event.id) : null),
    [event.id, onGetChannelThread],
  );
  const commentCount = fullThread?.length ?? 0;

  const submitComment = (): void => {
    if (commentDraft.trim() && onPostChannelComment) {
      onPostChannelComment(event.id, event.pubkey, event.kind, commentDraft.trim());
      setCommentDraft('');
    }
  };

  const avatarColor = pubkeyColor(event.pubkey);

  return (
    <View style={s.message}>
      <View style={s.msgHeader}>
        <View style={[s.avatar, {backgroundColor: avatarColor}]}>
          <Text style={s.avatarText}>{event.pubkey.slice(0, 2).toUpperCase()}</Text>
        </View>
        <Text style={s.author}>{`${event.pubkey.slice(0, 8)}…${event.pubkey.slice(-4)}`}</Text>
      </View>
      <MessageBody content={event.content} onLookupEvent={onLookupEvent} />
      <View style={s.metaRow}>
        <Text style={s.timestamp}>{relativeTime(event.created_at)}</Text>
        <View style={s.metaRight}>
          {onGetChannelThread && (
            <Pressable onPress={() => setExpanded(e => !e)} hitSlop={8}>
              <Text style={s.commentToggle}>
                {expanded ? '▲ comments' : `💬 ${commentCount > 0 ? commentCount : 'reply'}`}
              </Text>
            </Pressable>
          )}
          <SendProgress status={status} onRetry={onRetry} onCancel={onCancel} size={14} />
          {isModerator && onModerate && (
            <Pressable
              hitSlop={8}
              onPress={() =>
                Alert.alert('Hide this message?', 'It will be hidden community-wide and logged.', [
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
            <CommentThread nodes={fullThread} isModerator={isModerator} onModerate={onModerate} />
          ) : (
            <Text style={s.noComments}>No replies yet.</Text>
          )}
          {onPostChannelComment && (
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
}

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
  isModerator,
  onModerate,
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
    setShowJump(distFromBottom > 300);
  };

  const scrollToLatest = (): void => {
    listRef.current?.scrollToEnd({animated: true});
  };

  return (
    <View style={s.root}>
      <View style={s.headerRow}>
        <Pressable style={s.headerBody} onPress={onOpenDetail} hitSlop={6}>
          <Text style={s.name}>{channel.name}</Text>
          <Text style={s.headerHint}>Channel · tap for details ›</Text>
        </Pressable>
        {!isOwner && (onSubscribe || onUnsubscribe) && (
          <Pressable
            style={[s.subBtn, subscribed && s.subBtnActive]}
            hitSlop={6}
            onPress={() => (subscribed ? onUnsubscribe?.() : onSubscribe?.())}>
            <Text style={[s.subBtnText, subscribed && s.subBtnTextActive]}>
              {subscribed ? '✓ Subscribed' : '+ Subscribe'}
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
            onContentSizeChange={() => {
              listRef.current?.scrollToEnd({animated: false});
              setInitialScrollDone(true);
            }}
            renderItem={({item}) => (
              <MessageItem
                event={item}
                status={sendStatus?.get(item.id)}
                onRetry={onRetry ? () => onRetry(item.id) : undefined}
                onCancel={onCancel ? () => onCancel(item.id) : undefined}
                onLookupEvent={onGetEvent}
                onGetChannelThread={onGetChannelThread}
                onPostChannelComment={onPostChannelComment}
                isModerator={isModerator}
                onModerate={onModerate}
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
  headerRow: {flexDirection: 'row', alignItems: 'center', padding: space.md, borderBottomColor: colors.border, borderBottomWidth: 1, gap: space.sm},
  headerBody: {flex: 1},
  name: {color: colors.textPrimary, fontSize: typeScale.subheading, fontWeight: weight.bold},
  headerHint: {color: colors.accent, fontSize: typeScale.caption, marginTop: 3},
  muteBtn: {fontSize: 18},
  subBtn: {borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: 4, borderWidth: 1, borderColor: colors.accent},
  subBtnActive: {backgroundColor: colors.accent, borderColor: colors.accent},
  subBtnText: {fontSize: typeScale.caption, color: colors.accent, fontWeight: weight.semibold},
  subBtnTextActive: {color: colors.onAccent},
  feedWrap: {flex: 1},
  list: {paddingBottom: space.lg},
  empty: {flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xl},
  emptyText: {color: colors.textSecondary, fontSize: typeScale.label},
  message: {
    marginHorizontal: space.md,
    marginTop: space.sm,
    padding: space.md,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
  },
  msgHeader: {flexDirection: 'row', alignItems: 'center', gap: space.sm, marginBottom: 6},
  avatar: {
    width: 28, height: 28, borderRadius: 14,
    alignItems: 'center', justifyContent: 'center',
  },
  avatarText: {color: '#ffffff', fontSize: typeScale.micro, fontWeight: weight.bold},
  author: {color: colors.textSecondary, fontSize: typeScale.caption, fontWeight: weight.semibold},
  messageText: {color: colors.textPrimary, fontSize: typeScale.body, lineHeight: 22},
  metaRow: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 4},
  metaRight: {flexDirection: 'row', alignItems: 'center', gap: space.sm},
  timestamp: {fontSize: typeScale.micro, color: colors.textMuted},
  commentToggle: {fontSize: typeScale.caption, color: colors.accent},
  commentSection: {
    marginTop: space.sm,
    paddingTop: space.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  commentNode: {
    paddingVertical: 4,
    borderLeftWidth: 2,
    borderLeftColor: colors.borderLight,
    paddingLeft: space.sm,
    marginBottom: 4,
  },
  commentContent: {fontSize: typeScale.label, color: colors.textSecondary, lineHeight: 18},
  commentModRow: {flexDirection: 'row', gap: space.md, marginTop: 3},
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
