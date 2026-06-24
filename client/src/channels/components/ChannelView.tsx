/**
 * ChannelView — channel header + broadcast messages + owner composer.
 * Messages now use RichText (bold/italic/links) and show link bubbles.
 * A ↓ "return to latest" button appears when the user scrolls up.
 */
import React, {useEffect, useRef, useState} from 'react';
import {
  Alert,
  Clipboard,
  FlatList,
  Modal,
  NativeScrollEvent,
  NativeSyntheticEvent,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {chMuteId, isSourceMuted, toggleMute} from '../../notifications/notifications';
import type {Event} from 'nostr-tools/pure';
import type {Channel} from '../channels';
import type {SendStatus} from '../../nostr/outbox';
import {extractUrls} from '../../ui/LinkCard';
import {SafeWebView} from '../../ui/SafeWebView';
import {RichText} from '../../feed/components/RichText';
import {JumpButton} from '../../ui/JumpButton';
import {SendProgress} from '../../feed/components/SendProgress';
import {colors, space, radius, type as typeScale, weight} from '../../ui/theme';

export interface ChannelViewProps {
  channel: Channel;
  messages: Event[];
  isOwner: boolean;
  onBroadcast: (text: string) => void;
  onOpenDetail?: () => void;
  sendStatus?: ReadonlyMap<string, SendStatus>;
  onRetry?: (eventId: string) => void;
  onCancel?: (eventId: string) => void;
}

function relativeTime(ts: number): string {
  const diff = Math.floor(Date.now() / 1000) - ts;
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

const URL_RE = /https?:\/\/[^\s]+/g;

function extractDomain(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./, ''); }
  catch { return url.slice(0, 30); }
}

function splitContent(text: string): Array<{type: 'text'; value: string} | {type: 'link'; url: string}> {
  const parts: Array<{type: 'text'; value: string} | {type: 'link'; url: string}> = [];
  let last = 0;
  for (const match of text.matchAll(URL_RE)) {
    if (match.index! > last) parts.push({type: 'text', value: text.slice(last, match.index)});
    parts.push({type: 'link', url: match[0]});
    last = match.index! + match[0].length;
  }
  if (last < text.length) parts.push({type: 'text', value: text.slice(last)});
  return parts;
}

function MessageBody({content}: {content: string}): React.JSX.Element {
  const [dialogUrl, setDialogUrl] = useState<string | null>(null);
  const [webViewUrl, setWebViewUrl] = useState<string | null>(null);
  const parts = splitContent(content);
  const textOnly = parts.filter(p => p.type === 'text').map(p => (p.type === 'text' ? p.value : '')).join('');
  const links = parts.filter(p => p.type === 'link');

  return (
    <View>
      <RichText content={textOnly} style={s.messageText} />
      {links.length > 0 && (
        <View style={s.linkRow}>
          {links.map((p, i) =>
            p.type === 'link' ? (
              <Pressable key={i} style={s.linkBubble} onPress={() => setDialogUrl(p.url)}>
                <Text style={s.linkBubbleText}>🔗 {extractDomain(p.url)}</Text>
              </Pressable>
            ) : null
          )}
        </View>
      )}
      <Modal visible={dialogUrl !== null} transparent animationType="fade" onRequestClose={() => setDialogUrl(null)}>
        <Pressable style={s.dialogOverlay} onPress={() => setDialogUrl(null)}>
          <View style={s.dialog}>
            <Text style={s.dialogLabel}>LINK</Text>
            <Text style={s.dialogUrl} selectable>{dialogUrl ?? ''}</Text>
            <View style={s.dialogActions}>
              <Pressable style={s.dialogCopy} onPress={() => { Clipboard.setString(dialogUrl ?? ''); setDialogUrl(null); }}>
                <Text style={s.dialogCopyText}>Copy</Text>
              </Pressable>
              <Pressable style={s.dialogClose} onPress={() => setDialogUrl(null)}>
                <Text style={s.dialogCloseText}>Close</Text>
              </Pressable>
              <Pressable style={s.dialogOpen} onPress={() => { setWebViewUrl(dialogUrl); setDialogUrl(null); }}>
                <Text style={s.dialogOpenText}>Open</Text>
              </Pressable>
            </View>
          </View>
        </Pressable>
      </Modal>
      {webViewUrl !== null && <SafeWebView url={webViewUrl} onClose={() => setWebViewUrl(null)} />}
    </View>
  );
}

export function ChannelView({
  channel,
  messages,
  isOwner,
  onBroadcast,
  onOpenDetail,
  sendStatus,
  onRetry,
  onCancel,
}: ChannelViewProps): React.JSX.Element {
  const [draft, setDraft] = useState('');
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
  // Track whether the list has ever scrolled to end so we don't fire the initial auto-scroll jump button
  const [initialScrollDone, setInitialScrollDone] = useState(false);

  const send = (): void => {
    if (draft.trim()) {
      onBroadcast(draft);
      setDraft('');
    }
  };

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
              />
            )}
          />
          <JumpButton visible={showJump} direction="down" onPress={scrollToLatest} />
        </View>
      )}

      {isOwner && (
        <View style={s.composer}>
          <TextInput
            style={s.input}
            value={draft}
            onChangeText={setDraft}
            placeholder="Broadcast a message…"
            placeholderTextColor={colors.textMuted}
            onSubmitEditing={send}
            returnKeyType="send"
          />
          <Pressable style={s.sendBtn} onPress={send} accessibilityLabel="broadcast">
            <Text style={s.sendBtnText}>↑</Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}

function MessageItem({
  event,
  status,
  onRetry,
  onCancel,
}: {
  event: Event;
  status?: SendStatus;
  onRetry?: () => void;
  onCancel?: () => void;
}): React.JSX.Element {
  return (
    <View style={s.message}>
      <MessageBody content={event.content} />
      <View style={s.metaRow}>
        <Text style={s.timestamp}>{relativeTime(event.created_at)}</Text>
        <SendProgress status={status} onRetry={onRetry} onCancel={onCancel} size={14} />
      </View>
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
  feedWrap: {flex: 1},
  list: {paddingBottom: space.lg},
  empty: {flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xl},
  emptyText: {color: colors.textSecondary, fontSize: typeScale.label},
  message: {
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderBottomColor: colors.border,
    borderBottomWidth: 1,
  },
  messageText: {color: colors.textPrimary, fontSize: typeScale.body, lineHeight: 22},
  metaRow: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 4},
  timestamp: {fontSize: typeScale.micro, color: colors.textMuted},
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
    alignItems: 'center',
    padding: space.sm,
    gap: space.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  input: {
    flex: 1,
    backgroundColor: colors.surface,
    borderRadius: radius.pill,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    color: colors.textPrimary,
    fontSize: typeScale.body,
  },
  sendBtn: {
    width: 36, height: 36, borderRadius: 18,
    backgroundColor: colors.accent,
    alignItems: 'center', justifyContent: 'center',
  },
  sendBtnText: {color: colors.onAccent, fontSize: 18, fontWeight: weight.bold},
});
