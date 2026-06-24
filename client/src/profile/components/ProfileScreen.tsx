/**
 * ProfileScreen — redesigned with avatar, copyable npub chip, card posts,
 * pill channel badges, and a full-width blue Message button.
 */
import React, {useState} from 'react';
import {
  Clipboard,
  FlatList,
  Pressable,
  SafeAreaView,
  StyleSheet,
  Text,
  TextInput,
  ToastAndroid,
  View,
} from 'react-native';
import type {Profile} from '../profile';
import type {FeedItem} from '../../feed/feed';
import {MAX_DISPLAY_NAME} from '../displayName';
import {colors, space, radius, type as typeScale, weight} from '../../ui/theme';

export interface ProfileScreenProps {
  profile: Profile;
  onOpenChannel: (channelId: string) => void;
  onOpenPost?: (item: FeedItem) => void;
  onOpenDM?: (pubkey: string) => void;
  editable?: boolean;
  onSaveName?: (name: string) => void;
}

function initials(name: string | undefined | null): string {
  const n = name?.trim();
  if (!n) return '?';
  const words = n.split(/\s+/);
  if (words.length === 1) return n.slice(0, 2).toUpperCase();
  return ((words[0]?.[0] ?? '') + (words[words.length - 1]?.[0] ?? '')).toUpperCase();
}

function accentColorFor(pubkey: string): string {
  // Deterministic hue from pubkey
  const hue = parseInt(pubkey.slice(0, 6), 16) % 360;
  return `hsl(${hue}, 50%, 40%)`;
}

function shortNpub(npub: string): string {
  return npub.length > 24 ? `${npub.slice(0, 10)}…${npub.slice(-8)}` : npub;
}

function NpubChip({npub}: {npub: string}): React.JSX.Element {
  const copyNpub = (): void => {
    Clipboard.setString(npub);
    ToastAndroid.showWithGravity('Copied!', ToastAndroid.SHORT, ToastAndroid.BOTTOM);
  };
  return (
    <Pressable style={s.npubChip} onPress={copyNpub} hitSlop={4}>
      <Text style={s.npubChipText}>{shortNpub(npub)}</Text>
      <Text style={s.npubCopyIcon}> ⎘</Text>
    </Pressable>
  );
}

type ListItem =
  | {_type: 'avatar-header'}
  | {_type: 'channel-section'}
  | {_type: 'post-section'}
  | {_type: 'post'; item: FeedItem};

export function ProfileScreen({
  profile,
  onOpenChannel,
  onOpenPost,
  onOpenDM,
  editable,
  onSaveName,
}: ProfileScreenProps): React.JSX.Element {
  const [editing, setEditing] = useState(false);
  const [nameDraft, setNameDraft] = useState(profile.name ?? '');
  const avatarBg = accentColorFor(profile.pubkey);

  const saveName = (): void => {
    onSaveName?.(nameDraft.trim());
    setEditing(false);
  };

  const data: ListItem[] = [
    {_type: 'avatar-header'},
    ...(profile.channels.length > 0 ? [{_type: 'channel-section' as const}] : []),
    {_type: 'post-section'},
    ...profile.posts.map(p => ({_type: 'post' as const, item: p})),
  ];

  return (
    <SafeAreaView style={s.root}>
      <FlatList
        data={data}
        keyExtractor={(item, i) => {
          if (item._type === 'avatar-header') return 'avatar-header';
          if (item._type === 'channel-section') return 'channel-section';
          if (item._type === 'post-section') return 'post-section';
          return `post-${item.item.id}-${i}`;
        }}
        renderItem={({item}) => {
          if (item._type === 'avatar-header') {
            return (
              <View style={s.headerCard}>
                {/* Avatar */}
                <View style={[s.avatar, {backgroundColor: avatarBg}]}>
                  <Text style={s.avatarText}>{initials(profile.name)}</Text>
                </View>

                {/* Name row */}
                {editing ? (
                  <View style={s.editRow}>
                    <TextInput
                      style={s.nameInput}
                      value={nameDraft}
                      onChangeText={setNameDraft}
                      placeholder="Your display name"
                      placeholderTextColor={colors.textMuted}
                      maxLength={MAX_DISPLAY_NAME}
                      autoFocus
                      returnKeyType="done"
                      onSubmitEditing={saveName}
                    />
                    <Pressable style={s.nameSaveBtn} onPress={saveName}>
                      <Text style={s.nameSaveText}>Save</Text>
                    </Pressable>
                  </View>
                ) : (
                  <View style={s.nameRow}>
                    <Text style={s.name}>{profile.name?.trim() || 'Anonymous member'}</Text>
                    {editable && onSaveName && (
                      <Pressable hitSlop={8} onPress={() => { setNameDraft(profile.name ?? ''); setEditing(true); }}>
                        <Text style={s.editNameBtn}>{profile.name?.trim() ? 'Edit' : 'Set name'}</Text>
                      </Pressable>
                    )}
                  </View>
                )}

                {/* npub copy chip */}
                <NpubChip npub={profile.npub} />

                {/* Bio */}
                {profile.about ? <Text style={s.about}>{profile.about}</Text> : null}

                {/* Message button — only on others' profiles */}
                {!editable && onOpenDM && (
                  <Pressable style={s.dmBtn} onPress={() => onOpenDM(profile.pubkey)}>
                    <Text style={s.dmBtnText}>✉  Message</Text>
                  </Pressable>
                )}
              </View>
            );
          }

          if (item._type === 'channel-section') {
            return (
              <View>
                <Text style={s.sectionTitle}>CHANNELS</Text>
                <View style={s.channelPillRow}>
                  {profile.channels.map(c => (
                    <Pressable key={c.id} style={s.channelPill} onPress={() => onOpenChannel(c.id)}>
                      <Text style={s.channelPillText}>#{c.name}</Text>
                    </Pressable>
                  ))}
                </View>
              </View>
            );
          }

          if (item._type === 'post-section') {
            return <Text style={s.sectionTitle}>POSTS</Text>;
          }

          // post card
          return (
            <Pressable
              style={s.postCard}
              onPress={onOpenPost ? () => onOpenPost(item.item) : undefined}
              android_ripple={{color: '#ffffff0a'}}>
              {item.item.title ? (
                <Text style={s.postCardTitle}>{item.item.title}</Text>
              ) : null}
              <Text style={s.postCardContent} numberOfLines={3}>{item.item.content}</Text>
              <Text style={s.postCardMeta}>
                {new Date(item.item.createdAt * 1000).toLocaleDateString(undefined, {
                  year: 'numeric', month: 'short', day: 'numeric',
                })}
                {item.item.score ? `  ·  ${item.item.score > 0 ? '+' : ''}${item.item.score}` : ''}
              </Text>
            </Pressable>
          );
        }}
        ListEmptyComponent={
          <View style={s.empty}>
            <Text style={s.emptyText}>No posts yet.</Text>
          </View>
        }
      />
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},

  // Avatar + name card
  headerCard: {
    alignItems: 'center',
    paddingVertical: space.xl,
    paddingHorizontal: space.lg,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    gap: space.sm,
  },
  avatar: {
    width: 80,
    height: 80,
    borderRadius: 40,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: space.sm,
  },
  avatarText: {fontSize: 32, fontWeight: weight.bold, color: '#fff'},
  nameRow: {flexDirection: 'row', alignItems: 'center', gap: space.sm},
  name: {fontSize: typeScale.subheading, fontWeight: weight.bold, color: colors.textPrimary},
  editNameBtn: {fontSize: typeScale.label, color: colors.accent, fontWeight: weight.semibold},
  editRow: {flexDirection: 'row', alignItems: 'center', gap: space.sm, width: '100%'},
  nameInput: {
    flex: 1,
    fontSize: typeScale.subheading,
    fontWeight: weight.bold,
    color: colors.textPrimary,
    borderBottomWidth: 1,
    borderBottomColor: colors.accent,
    paddingVertical: 2,
    textAlign: 'center',
  },
  nameSaveBtn: {backgroundColor: colors.accent, borderRadius: radius.sm, paddingHorizontal: space.md, paddingVertical: 6},
  nameSaveText: {color: colors.onAccent, fontSize: typeScale.label, fontWeight: weight.bold},

  // npub chip
  npubChip: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surfaceAlt,
    borderRadius: radius.pill,
    paddingHorizontal: space.md,
    paddingVertical: 5,
    borderWidth: 1,
    borderColor: colors.border,
  },
  npubChipText: {fontSize: typeScale.caption, color: colors.textMuted, fontFamily: 'monospace'},
  npubCopyIcon: {fontSize: typeScale.caption, color: colors.accent},

  about: {fontSize: typeScale.body, color: colors.textSecondary, textAlign: 'center', lineHeight: 22},

  dmBtn: {
    marginTop: space.sm,
    alignSelf: 'stretch',
    backgroundColor: colors.accent,
    borderRadius: radius.pill,
    paddingVertical: 12,
    alignItems: 'center',
  },
  dmBtnText: {color: colors.onAccent, fontSize: typeScale.body, fontWeight: weight.bold},

  // Section headers
  sectionTitle: {
    fontSize: typeScale.micro,
    color: colors.textMuted,
    fontWeight: weight.semibold,
    letterSpacing: 0.8,
    paddingHorizontal: space.md,
    paddingTop: space.lg,
    paddingBottom: space.xs,
  },

  // Channel pills
  channelPillRow: {flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: space.md, gap: space.xs, paddingBottom: space.sm},
  channelPill: {
    backgroundColor: colors.tagBg,
    borderRadius: radius.pill,
    paddingHorizontal: space.md,
    paddingVertical: 6,
    borderWidth: 1,
    borderColor: colors.borderLight,
  },
  channelPillText: {color: colors.link, fontSize: typeScale.label, fontWeight: weight.semibold},

  // Post cards
  postCard: {
    marginHorizontal: space.md,
    marginVertical: space.xs,
    padding: space.md,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    gap: 4,
  },
  postCardTitle: {fontSize: typeScale.label, fontWeight: weight.bold, color: colors.textPrimary},
  postCardContent: {fontSize: typeScale.label, color: colors.textSecondary, lineHeight: 20},
  postCardMeta: {fontSize: typeScale.micro, color: colors.textMuted, marginTop: 2},

  empty: {flex: 1, alignItems: 'center', paddingTop: space.xl},
  emptyText: {fontSize: typeScale.body, color: colors.textSecondary},
});
