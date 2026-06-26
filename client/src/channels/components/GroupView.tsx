/**
 * GroupView — NIP-29 relay-managed group screen.
 *
 * Shows the relay-authoritative member list (39002) with admin badges (39001), a join/leave
 * control, an owner/admin Kick action (9001), and group chat (kind 9). Unlike a NIP-53 channel,
 * posting and kicking are enforced by the RELAY: a non-member's chat and a non-admin's kick are
 * rejected server-side, so this UI is a thin, honest reflection of relay-enforced state.
 */
import React, {useMemo, useRef, useState} from 'react';
import {FlatList, Pressable, StyleSheet, Text, TextInput, View} from 'react-native';
import type {Event} from 'nostr-tools/pure';
import {colors, space, radius, type as typeScale, weight} from '../../ui/theme';

export interface GroupViewProps {
  groupId: string;
  name: string;
  about?: string;
  closed?: boolean;
  members: string[];
  admins: string[];
  messages: Event[]; // kind-9 group chat, oldest first
  currentUserPubkey?: string;
  isMember: boolean;
  isAdmin: boolean;
  onJoin: () => void;
  onLeave: () => void;
  onKick: (pubkey: string) => void;
  onPostChat: (text: string) => void;
  onBack: () => void;
}

function short(pubkey: string): string {
  return `${pubkey.slice(0, 8)}…${pubkey.slice(-4)}`;
}

const AVATAR_COLORS = ['#3b82f6', '#8b5cf6', '#ec4899', '#f59e0b', '#10b981', '#06b6d4', '#ef4444'];
function pubkeyColor(pubkey: string): string {
  let hash = 0;
  for (let i = 0; i < pubkey.length; i++) hash = (hash * 31 + pubkey.charCodeAt(i)) | 0;
  return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length] as string;
}

export function GroupView(props: GroupViewProps): React.JSX.Element {
  const {
    name, about, closed, members, admins, messages, currentUserPubkey,
    isMember, isAdmin, onJoin, onLeave, onKick, onPostChat, onBack,
  } = props;
  const [draft, setDraft] = useState('');
  const [showMembers, setShowMembers] = useState(false);
  const listRef = useRef<FlatList<Event>>(null);

  const adminSet = useMemo(() => new Set(admins), [admins]);

  const send = (): void => {
    const text = draft.trim();
    if (!text) return;
    onPostChat(text);
    setDraft('');
  };

  return (
    <View style={s.root}>
      {/* Header */}
      <View style={s.header}>
        <Pressable onPress={onBack} hitSlop={8} accessibilityLabel="group-back">
          <Text style={s.back}>←</Text>
        </Pressable>
        <View style={{flex: 1}}>
          <Text style={s.name} numberOfLines={1}>{name}</Text>
          <Pressable onPress={() => setShowMembers(v => !v)} accessibilityLabel="toggle-members">
            <Text style={s.sub}>
              {members.length} member{members.length === 1 ? '' : 's'}
              {closed ? ' · closed' : ' · open'} · {showMembers ? 'hide' : 'show'}
            </Text>
          </Pressable>
        </View>
        {isMember ? (
          <Pressable style={[s.pill, s.leave]} onPress={onLeave} accessibilityLabel="leave-group">
            <Text style={s.pillText}>Leave</Text>
          </Pressable>
        ) : (
          <Pressable style={[s.pill, s.join]} onPress={onJoin} accessibilityLabel="join-group">
            <Text style={s.pillText}>Join</Text>
          </Pressable>
        )}
      </View>

      {about ? <Text style={s.about}>{about}</Text> : null}

      {/* Member list (expandable) */}
      {showMembers && (
        <View style={s.memberPanel}>
          {members.map(pk => (
            <View key={pk} style={s.memberRow}>
              <View style={[s.avatar, {backgroundColor: pubkeyColor(pk)}]} />
              <Text style={s.memberId} numberOfLines={1}>
                {pk === currentUserPubkey ? 'You' : short(pk)}
              </Text>
              {adminSet.has(pk) && <Text style={s.adminBadge}>ADMIN</Text>}
              {isAdmin && pk !== currentUserPubkey && (
                <Pressable
                  style={s.kickBtn}
                  onPress={() => onKick(pk)}
                  accessibilityLabel={`kick-${pk}`}>
                  <Text style={s.kickText}>Kick</Text>
                </Pressable>
              )}
            </View>
          ))}
          {members.length === 0 && <Text style={s.empty}>No members loaded yet.</Text>}
        </View>
      )}

      {/* Chat */}
      <FlatList
        ref={listRef}
        style={s.chat}
        data={messages}
        keyExtractor={m => m.id}
        onContentSizeChange={() => listRef.current?.scrollToEnd({animated: false})}
        ListEmptyComponent={<Text style={s.empty}>No messages yet.</Text>}
        renderItem={({item}) => (
          <View style={s.msg}>
            <View style={s.msgHeader}>
              <View style={[s.avatarSm, {backgroundColor: pubkeyColor(item.pubkey)}]} />
              <Text style={s.msgAuthor}>
                {item.pubkey === currentUserPubkey ? 'You' : short(item.pubkey)}
              </Text>
              {adminSet.has(item.pubkey) && <Text style={s.adminBadgeSm}>ADMIN</Text>}
            </View>
            <Text style={s.msgBody}>{item.content}</Text>
          </View>
        )}
      />

      {/* Composer — only members may post (relay enforces this too) */}
      {isMember ? (
        <View style={s.composer}>
          <TextInput
            style={s.composerInput}
            value={draft}
            onChangeText={setDraft}
            placeholder="Message"
            placeholderTextColor={colors.textMuted}
            multiline
            blurOnSubmit={false}
            accessibilityLabel="group-composer"
          />
          <Pressable style={s.sendBtn} onPress={send} accessibilityLabel="group-send">
            <Text style={s.sendText}>Send</Text>
          </Pressable>
        </View>
      ) : (
        <Text style={s.joinHint}>Join this group to send messages.</Text>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  header: {flexDirection: 'row', alignItems: 'center', gap: space.sm, padding: space.md},
  back: {color: colors.textPrimary, fontSize: 22, paddingRight: 4},
  name: {color: colors.textPrimary, fontSize: typeScale.subheading, fontWeight: weight.bold},
  sub: {color: colors.textSecondary, fontSize: typeScale.caption, marginTop: 2},
  about: {color: colors.textSecondary, fontSize: typeScale.label, paddingHorizontal: space.md, paddingBottom: space.sm},
  pill: {borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: 6},
  join: {backgroundColor: colors.accent},
  leave: {backgroundColor: colors.surfaceHover},
  pillText: {color: '#fff', fontWeight: weight.semibold, fontSize: typeScale.caption},
  memberPanel: {
    backgroundColor: colors.surface,
    marginHorizontal: space.md,
    borderRadius: radius.md,
    padding: space.sm,
    marginBottom: space.sm,
  },
  memberRow: {flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: 6},
  avatar: {width: 24, height: 24, borderRadius: 12},
  avatarSm: {width: 18, height: 18, borderRadius: 9},
  memberId: {color: colors.textPrimary, fontSize: typeScale.label, flex: 1},
  adminBadge: {
    color: colors.accent, fontSize: typeScale.micro, fontWeight: weight.bold,
    borderWidth: 1, borderColor: colors.accent, borderRadius: radius.sm, paddingHorizontal: 4, paddingVertical: 1,
  },
  adminBadgeSm: {color: colors.accent, fontSize: typeScale.micro, fontWeight: weight.bold},
  kickBtn: {backgroundColor: colors.danger, borderRadius: radius.sm, paddingHorizontal: space.sm, paddingVertical: 3},
  kickText: {color: '#fff', fontSize: typeScale.micro, fontWeight: weight.bold},
  chat: {flex: 1, paddingHorizontal: space.md},
  msg: {
    backgroundColor: colors.surface, borderRadius: radius.md, padding: space.sm,
    marginVertical: 3, borderWidth: 1, borderColor: colors.border,
  },
  msgHeader: {flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 3},
  msgAuthor: {color: colors.textSecondary, fontSize: typeScale.caption},
  msgBody: {color: colors.textPrimary, fontSize: typeScale.body, lineHeight: 20},
  empty: {color: colors.textMuted, fontSize: typeScale.label, textAlign: 'center', padding: space.lg},
  composer: {flexDirection: 'row', alignItems: 'flex-end', gap: space.sm, padding: space.md},
  composerInput: {
    flex: 1, color: colors.textPrimary, backgroundColor: colors.surface,
    borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: space.sm, maxHeight: 120,
  },
  sendBtn: {backgroundColor: colors.accent, borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: space.sm},
  sendText: {color: '#fff', fontWeight: weight.semibold},
  joinHint: {color: colors.textMuted, fontSize: typeScale.label, textAlign: 'center', padding: space.md},
});
