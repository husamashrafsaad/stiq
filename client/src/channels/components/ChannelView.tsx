/**
 * ChannelView (PLAN.md Phase 4). Channel header + invite card + broadcast messages.
 * Owner gets a composer; messages show relative timestamps and embedded link cards.
 */
import React, {useRef, useState} from 'react';
import {
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import type {Event} from 'nostr-tools/pure';
import type {Channel} from '../channels';
import type {SendStatus} from '../../nostr/outbox';
import {LinkCard, extractUrls} from '../../ui/LinkCard';
import {SendProgress} from '../../feed/components/SendProgress';
import {colors, space, radius, type as typeScale, weight} from '../../ui/theme';

export interface ChannelViewProps {
  channel: Channel;
  messages: Event[];
  isOwner: boolean;
  onBroadcast: (text: string) => void;
  /** Open the channel detail page (tap the title). */
  onOpenDetail?: () => void;
  /** Optimistic delivery status by event id (drives the per-message ring). */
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

  const send = (): void => {
    if (draft.trim()) {
      onBroadcast(draft);
      setDraft('');
    }
  };

  return (
    <View style={s.root}>
      {/* Channel header — tappable title that identifies the page and opens its detail. */}
      <Pressable style={s.header} onPress={onOpenDetail} hitSlop={6}>
        <Text style={s.name}>{channel.name}</Text>
        <Text style={s.headerHint}>Channel · tap for details ›</Text>
      </Pressable>

      {/* Messages — open scrolled to the latest broadcast (newest is last; oldest-first data). */}
      {messages.length === 0 ? (
        <View style={s.empty}>
          <Text style={s.emptyText}>No broadcasts yet.</Text>
        </View>
      ) : (
        <FlatList
          ref={listRef}
          data={messages}
          keyExtractor={m => m.id}
          contentContainerStyle={s.list}
          onContentSizeChange={() => listRef.current?.scrollToEnd({animated: false})}
          renderItem={({item}) => (
            <MessageItem
              event={item}
              status={sendStatus?.get(item.id)}
              onRetry={onRetry ? () => onRetry(item.id) : undefined}
              onCancel={onCancel ? () => onCancel(item.id) : undefined}
            />
          )}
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
  const urls = extractUrls(event.content);
  // Strip bare URLs from display text so they don't double-render
  const displayText = event.content.replace(/https?:\/\/[^\s<>"'()]+/g, '').trim();

  return (
    <View style={s.message}>
      <Text style={s.messageText}>{displayText || event.content}</Text>
      {urls.map(url => <LinkCard key={url} url={url} />)}
      <View style={s.metaRow}>
        <Text style={s.timestamp}>{relativeTime(event.created_at)}</Text>
        <SendProgress status={status} onRetry={onRetry} onCancel={onCancel} size={14} />
      </View>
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
  headerHint: {color: colors.accent, fontSize: typeScale.caption, marginTop: 3},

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
  timestamp: {
    fontSize: typeScale.micro,
    color: colors.textMuted,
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
