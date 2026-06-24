/**
 * ConversationView — one DM thread + composer (PLAN.md §3 / Step 17 + Phase 6 restyle).
 * Front-end only — the DM backend (NIP-17, send path) is unchanged.
 */
import React, {useEffect, useState} from 'react';
import {Alert, Clipboard, FlatList, Modal, Pressable, StyleSheet, Text, TextInput, View} from 'react-native';
import {dmMuteId, isSourceMuted, toggleMute} from '../../notifications/notifications';
import {SafeWebView} from '../../ui/SafeWebView';
import {NostrLinkPreview, type NostrEventSummary} from '../../ui/NostrLinkPreview';
import type {Conversation} from '../conversations';
import {colors, space, radius, type as typeScale, weight} from '../../ui/theme';

export interface ConversationViewProps {
  conversation: Conversation;
  selfPubkey: string;
  /** Resolved display name for the peer, if known — shown instead of the shortened npub. */
  peerDisplayName?: string;
  onSend: (text: string) => void;
  onBack?: () => void;
  onGetEvent?: (id: string) => NostrEventSummary | null;
}

function shortNpub(npub: string): string {
  return npub.length > 20 ? `${npub.slice(0, 16)}…` : npub;
}

const CONTENT_RE = /nostr:(?:nevent1|note1)[a-z0-9]+|https?:\/\/[^\s]+/g;

function extractDomain(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./, ''); }
  catch { return url.slice(0, 30); }
}

type DmPart =
  | {type: 'text'; value: string}
  | {type: 'link'; url: string}
  | {type: 'nostr'; uri: string};

function splitText(text: string): DmPart[] {
  const parts: DmPart[] = [];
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

function DmMessageBody({
  text,
  isMine,
  onGetEvent,
}: {
  text: string;
  isMine: boolean;
  onGetEvent?: (id: string) => NostrEventSummary | null;
}): React.JSX.Element {
  const [dialogUrl, setDialogUrl] = useState<string | null>(null);
  const [webViewUrl, setWebViewUrl] = useState<string | null>(null);
  const parts = splitText(text);
  const plainText = parts.filter(p => p.type === 'text').map(p => (p.type === 'text' ? p.value : '')).join('');
  const httpLinks = parts.filter(p => p.type === 'link');
  const nostrLinks = parts.filter(p => p.type === 'nostr');

  return (
    <View>
      {plainText.length > 0 && (
        <Text style={[s.text, isMine ? s.textMine : s.textTheirs]}>{plainText}</Text>
      )}
      {httpLinks.length > 0 && (
        <View style={s.linkRow}>
          {httpLinks.map((p, i) =>
            p.type === 'link' ? (
              <Pressable key={i} style={s.linkBubble} onPress={() => setDialogUrl(p.url)}>
                <Text style={s.linkBubbleText}>🔗 {extractDomain(p.url)}</Text>
              </Pressable>
            ) : null
          )}
        </View>
      )}
      {nostrLinks.map((p, i) =>
        p.type === 'nostr' ? (
          <NostrLinkPreview
            key={i}
            uri={p.uri}
            onLookup={id => onGetEvent ? onGetEvent(id) : null}
          />
        ) : null
      )}
      <Modal visible={dialogUrl !== null} transparent animationType="fade" onRequestClose={() => setDialogUrl(null)}>
        <Pressable style={s.dialogOverlay} onPress={() => setDialogUrl(null)}>
          <View style={s.linkDialog}>
            <Text style={s.linkDialogLabel}>LINK</Text>
            <Text style={s.linkDialogUrl} selectable>{dialogUrl ?? ''}</Text>
            <View style={s.linkDialogActions}>
              <Pressable style={s.linkDialogCopy} onPress={() => { Clipboard.setString(dialogUrl ?? ''); setDialogUrl(null); }}>
                <Text style={s.linkDialogCopyText}>Copy</Text>
              </Pressable>
              <Pressable style={s.linkDialogClose} onPress={() => setDialogUrl(null)}>
                <Text style={s.linkDialogCloseText}>Close</Text>
              </Pressable>
              <Pressable style={s.linkDialogOpen} onPress={() => { setWebViewUrl(dialogUrl); setDialogUrl(null); }}>
                <Text style={s.linkDialogOpenText}>Open</Text>
              </Pressable>
            </View>
          </View>
        </Pressable>
      </Modal>
      {webViewUrl !== null && <SafeWebView url={webViewUrl} onClose={() => setWebViewUrl(null)} />}
    </View>
  );
}

export function ConversationView({
  conversation,
  selfPubkey,
  peerDisplayName,
  onSend,
  onBack,
  onGetEvent,
}: ConversationViewProps): React.JSX.Element {
  const [draft, setDraft] = useState('');
  const [muted, setMuted] = useState(false);
  const muteId = dmMuteId(conversation.peer);

  useEffect(() => {
    void isSourceMuted(muteId).then(setMuted);
  }, [muteId]);

  const handleMuteToggle = (): void => {
    void toggleMute(muteId).then(newMuted => {
      setMuted(newMuted);
      Alert.alert(newMuted ? 'Notifications muted' : 'Notifications unmuted');
    });
  };
  const send = (): void => {
    if (draft.trim()) {
      onSend(draft);
      setDraft('');
    }
  };

  return (
    <View style={s.root}>
      {/* Header with back button */}
      <View style={s.header}>
        {onBack && (
          <Pressable onPress={onBack} hitSlop={8} style={s.backBtn}>
            <Text style={s.backText}>←</Text>
          </Pressable>
        )}
        <Text style={s.peerName} numberOfLines={1}>
          {peerDisplayName ?? shortNpub(conversation.peerNpub)}
        </Text>
        <Pressable onPress={handleMuteToggle} hitSlop={8}>
          <Text style={s.muteBtn}>{muted ? '🔕' : '🔔'}</Text>
        </Pressable>
      </View>

      <FlatList
        data={conversation.messages}
        keyExtractor={m => m.id}
        contentContainerStyle={s.list}
        renderItem={({item}) => {
          const isMine = item.sender === selfPubkey;
          const statusIcon =
            item.status === 'sending' ? ' ·' :
            item.status === 'failed' ? ' ✕' :
            item.status === 'sent' ? ' ✓' : '';
          return (
            <View style={[s.bubble, isMine ? s.mine : s.theirs]}>
              <DmMessageBody text={item.text} isMine={isMine} onGetEvent={onGetEvent} />
              {isMine && statusIcon ? (
                <Text style={[s.status, item.status === 'failed' && s.statusFailed]}>
                  {statusIcon}
                </Text>
              ) : null}
            </View>
          );
        }}
      />

      {/* Composer */}
      <View style={s.composer}>
        <TextInput
          style={s.input}
          value={draft}
          onChangeText={setDraft}
          placeholder="Message…"
          placeholderTextColor={colors.textMuted}
          onSubmitEditing={send}
          returnKeyType="send"
        />
        <Pressable style={s.sendBtn} onPress={send} accessibilityLabel="send-dm">
          <Text style={s.sendBtnText}>↑</Text>
        </Pressable>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  backBtn: {marginRight: space.md},
  backText: {fontSize: 20, color: colors.accent},
  peerName: {fontSize: typeScale.body, fontWeight: weight.semibold, color: colors.textPrimary, flex: 1},
  muteBtn: {fontSize: 18},
  list: {padding: space.md, gap: space.xs},
  bubble: {
    maxWidth: '80%',
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderRadius: radius.lg,
    marginVertical: 3,
  },
  mine: {alignSelf: 'flex-end', backgroundColor: colors.accent},
  theirs: {alignSelf: 'flex-start', backgroundColor: colors.surface},
  text: {fontSize: typeScale.body, lineHeight: 20},
  textMine: {color: colors.onAccent},
  textTheirs: {color: colors.textPrimary},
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
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sendBtnText: {color: colors.onAccent, fontSize: 18, fontWeight: weight.bold},
  status: {fontSize: 10, opacity: 0.7, color: colors.onAccent},
  statusFailed: {color: colors.danger},
  linkRow: {flexDirection: 'row', flexWrap: 'wrap', gap: space.xs, marginTop: space.xs},
  linkBubble: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surfaceHover,
    borderRadius: radius.md,
    paddingHorizontal: space.sm,
    paddingVertical: 4,
  },
  linkBubbleText: {color: colors.link, fontSize: typeScale.caption, fontWeight: weight.semibold},
  dialogOverlay: {flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'center', alignItems: 'center'},
  linkDialog: {backgroundColor: colors.surface, borderRadius: radius.lg, padding: space.lg, width: '85%', gap: space.md},
  linkDialogLabel: {fontSize: typeScale.caption, color: colors.textMuted, fontWeight: weight.semibold, letterSpacing: 0.5},
  linkDialogUrl: {fontSize: typeScale.label, color: colors.textPrimary, lineHeight: 20},
  linkDialogActions: {flexDirection: 'row', gap: space.sm, justifyContent: 'flex-end'},
  linkDialogCopy: {backgroundColor: colors.surfaceAlt, borderRadius: radius.sm, paddingHorizontal: space.lg, paddingVertical: space.sm},
  linkDialogCopyText: {color: colors.textPrimary, fontSize: typeScale.label, fontWeight: weight.semibold},
  linkDialogClose: {backgroundColor: colors.surfaceAlt, borderRadius: radius.sm, paddingHorizontal: space.lg, paddingVertical: space.sm},
  linkDialogCloseText: {color: colors.textSecondary, fontSize: typeScale.label},
  linkDialogOpen: {backgroundColor: colors.accent, borderRadius: radius.sm, paddingHorizontal: space.lg, paddingVertical: space.sm},
  linkDialogOpenText: {color: colors.onAccent, fontSize: typeScale.label, fontWeight: weight.bold},
});
