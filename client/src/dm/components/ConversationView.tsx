/**
 * ConversationView — one DM thread + composer (PLAN.md §3 / Step 17 + Phase 6 restyle).
 * Front-end only — the DM backend (NIP-17, send path) is unchanged.
 */
import React, {useState} from 'react';
import {FlatList, Pressable, StyleSheet, Text, TextInput, View} from 'react-native';
import type {Conversation} from '../conversations';
import {colors, space, radius, type as typeScale, weight} from '../../ui/theme';

export interface ConversationViewProps {
  conversation: Conversation;
  selfPubkey: string;
  onSend: (text: string) => void;
  onBack?: () => void;
}

function shortNpub(npub: string): string {
  return npub.length > 20 ? `${npub.slice(0, 16)}…` : npub;
}

export function ConversationView({
  conversation,
  selfPubkey,
  onSend,
  onBack,
}: ConversationViewProps): React.JSX.Element {
  const [draft, setDraft] = useState('');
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
        <Text style={s.peerName} numberOfLines={1}>{shortNpub(conversation.peerNpub)}</Text>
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
              <Text style={[s.text, isMine ? s.textMine : s.textTheirs]}>
                {item.text}
                {isMine && statusIcon ? (
                  <Text style={[s.status, item.status === 'failed' && s.statusFailed]}>
                    {statusIcon}
                  </Text>
                ) : null}
              </Text>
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
});
