/**
 * ChannelView (PLAN.md Phase 4). Channel header + invite card + broadcast messages.
 * Owner gets a composer; messages show relative timestamps and embedded link cards.
 */
import React, {useState} from 'react';
import {
  FlatList,
  Pressable,
  Share,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import type {Event} from 'nostr-tools/pure';
import type {Channel} from '../channels';
import {buildInviteLink} from '../invite';
import {LinkCard, extractUrls} from '../../ui/LinkCard';
import {colors, space, radius, type as typeScale, weight} from '../../ui/theme';

export interface ChannelViewProps {
  channel: Channel;
  messages: Event[];
  isOwner: boolean;
  onBroadcast: (text: string) => void;
}

function relativeTime(ts: number): string {
  const diff = Math.floor(Date.now() / 1000) - ts;
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

export function ChannelView({
  channel,
  messages,
  isOwner,
  onBroadcast,
}: ChannelViewProps): React.JSX.Element {
  const [draft, setDraft] = useState('');
  const [inviteExpanded, setInviteExpanded] = useState(false);
  const inviteLink = buildInviteLink(channel.id);

  const send = (): void => {
    if (draft.trim()) {
      onBroadcast(draft);
      setDraft('');
    }
  };

  const shareInvite = (): void => {
    void Share.share({message: inviteLink, title: `Join ${channel.name}`});
  };

  return (
    <View style={s.root}>
      {/* Channel header */}
      <View style={s.header}>
        <Text style={s.name}>{channel.name}</Text>
        {channel.about ? <Text style={s.about}>{channel.about}</Text> : null}
      </View>

      {/* Invite card */}
      <Pressable style={s.inviteCard} onPress={() => setInviteExpanded(e => !e)}>
        <View style={s.inviteRow}>
          <Text style={s.inviteLabel}>📨  Invite link</Text>
          <Text style={s.inviteChevron}>{inviteExpanded ? '▲' : '▼'}</Text>
        </View>
        {inviteExpanded && (
          <>
            <Text style={s.inviteLink} selectable numberOfLines={2}>{inviteLink}</Text>
            <Pressable style={s.shareBtn} onPress={shareInvite}>
              <Text style={s.shareBtnText}>Share ↗</Text>
            </Pressable>
          </>
        )}
      </Pressable>

      {/* Messages */}
      {messages.length === 0 ? (
        <View style={s.empty}>
          <Text style={s.emptyText}>No broadcasts yet.</Text>
        </View>
      ) : (
        <FlatList
          data={messages}
          keyExtractor={m => m.id}
          contentContainerStyle={s.list}
          renderItem={({item}) => <MessageItem event={item} />}
        />
      )}

      {/* Owner broadcast composer */}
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

function MessageItem({event}: {event: Event}): React.JSX.Element {
  const urls = extractUrls(event.content);
  // Strip bare URLs from display text so they don't double-render
  const displayText = event.content.replace(/https?:\/\/[^\s<>"'()]+/g, '').trim();

  return (
    <View style={s.message}>
      <Text style={s.messageText}>{displayText || event.content}</Text>
      {urls.map(url => <LinkCard key={url} url={url} />)}
      <Text style={s.timestamp}>{relativeTime(event.created_at)}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  header: {
    padding: space.md,
    borderBottomColor: colors.border,
    borderBottomWidth: 1,
  },
  name: {color: colors.textPrimary, fontSize: typeScale.subheading, fontWeight: weight.bold},
  about: {color: colors.textSecondary, fontSize: typeScale.caption, marginTop: 4},

  inviteCard: {
    margin: space.md,
    padding: space.sm,
    backgroundColor: colors.surface,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.borderLight,
  },
  inviteRow: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'},
  inviteLabel: {fontSize: typeScale.label, color: colors.accent, fontWeight: weight.semibold},
  inviteChevron: {fontSize: typeScale.caption, color: colors.textMuted},
  inviteLink: {
    fontSize: typeScale.micro,
    color: colors.textMuted,
    marginTop: space.xs,
    fontFamily: 'monospace',
  },
  shareBtn: {
    marginTop: space.xs,
    alignSelf: 'flex-start',
    backgroundColor: colors.tagBg,
    borderRadius: radius.sm,
    paddingHorizontal: space.sm,
    paddingVertical: 4,
  },
  shareBtnText: {fontSize: typeScale.caption, color: colors.accent, fontWeight: weight.semibold},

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
  timestamp: {
    fontSize: typeScale.micro,
    color: colors.textMuted,
    marginTop: 4,
  },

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
});
