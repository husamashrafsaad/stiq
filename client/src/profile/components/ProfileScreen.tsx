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
import {gradientFromSeed, type GradientSpec} from '../../media/gradient';
import {GradientAvatar} from '../../ui/GradientAvatar';
import {GradientMaker} from '../../ui/GradientMaker';
import {colors, space, radius, type as typeScale, weight} from '../../ui/theme';

export interface ProfileScreenProps {
  profile: Profile;
  onOpenChannel: (channelId: string) => void;
  onOpenPost?: (item: FeedItem) => void;
  onOpenDM?: (pubkey: string) => void;
  editable?: boolean;
  onSaveName?: (name: string) => void;
  /** Set or change the viewer's identity gradient. Provided only on the viewer's own profile. */
  onSetGradient?: (spec: GradientSpec) => void;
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
  | {_type: 'gradient-section'}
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
  onSetGradient,
}: ProfileScreenProps): React.JSX.Element {
  const [editing, setEditing] = useState(false);
  // The gradient editor stays collapsed until the user taps to open it.
  const [gradOpen, setGradOpen] = useState(false);
  const [nameDraft, setNameDraft] = useState(profile.name ?? '');
  // The gradient currently saved for this identity (own profile: updated locally on save, since the
  // captured profile prop is stale after a change). Falls back to the deterministic seed gradient.
  const [savedGradient, setSavedGradient] = useState<GradientSpec | undefined>(profile.gradient);
  // The working copy being edited in the maker.
  const [gradDraft, setGradDraft] = useState<GradientSpec>(
    () => profile.gradient ?? gradientFromSeed(profile.npub),
  );

  const saveName = (): void => {
    onSaveName?.(nameDraft.trim());
    setEditing(false);
  };

  const saveGradient = (): void => {
    onSetGradient?.(gradDraft);
    setSavedGradient(gradDraft);
    ToastAndroid.showWithGravity('Gradient saved', ToastAndroid.SHORT, ToastAndroid.BOTTOM);
  };

  // The gradient editor is shown only on the viewer's own profile.
  const showGradientSection = !!editable && !!onSetGradient;
  // What to paint for this identity: the saved gradient (own profile reflects edits immediately),
  // else undefined → the renderer derives one from the npub seed.
  const shownGradient = savedGradient;

  const data: ListItem[] = [
    {_type: 'avatar-header'},
    ...(showGradientSection ? [{_type: 'gradient-section' as const}] : []),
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
          if (item._type === 'gradient-section') return 'gradient-section';
          if (item._type === 'channel-section') return 'channel-section';
          if (item._type === 'post-section') return 'post-section';
          return `post-${item.item.id}-${i}`;
        }}
        renderItem={({item}) => {
          if (item._type === 'avatar-header') {
            return (
              <View style={s.headerCard}>
                {/* Gradient identity avatar */}
                <View style={s.avatarWrap}>
                  <GradientAvatar gradient={shownGradient} seed={profile.npub} size={84} ring />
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

          if (item._type === 'gradient-section') {
            const dirty = JSON.stringify(gradDraft) !== JSON.stringify(savedGradient);
            // Collapsed: a single tappable row that previews the current gradient and opens the editor.
            if (!gradOpen) {
              return (
                <Pressable
                  style={s.gradRow}
                  onPress={() => {
                    setGradDraft(savedGradient ?? gradientFromSeed(profile.npub));
                    setGradOpen(true);
                  }}>
                  <GradientAvatar gradient={shownGradient} seed={profile.npub} size={40} radius={radius.md} />
                  <View style={s.gradRowText}>
                    <Text style={s.gradRowTitle}>Identity gradient</Text>
                    <Text style={s.gradRowHint}>Tap to edit how the community recognizes you</Text>
                  </View>
                  <Text style={s.gradRowChevron}>›</Text>
                </Pressable>
              );
            }
            // Expanded: the full editor.
            return (
              <View style={s.gradientCard}>
                <View style={s.gradCardHeader}>
                  <Text style={s.sectionTitleInline}>IDENTITY GRADIENT</Text>
                  <Pressable hitSlop={8} onPress={() => { setGradDraft(savedGradient ?? gradientFromSeed(profile.npub)); setGradOpen(false); }}>
                    <Text style={s.gradCollapse}>Done</Text>
                  </Pressable>
                </View>
                <Text style={s.gradHelp}>
                  This gradient is how the community recognizes you — no name, no face. Make it
                  yours; change it whenever you like.
                </Text>
                <View style={s.gradMakerWrap}>
                  <GradientMaker value={gradDraft} onChange={setGradDraft} previewSize={120} />
                </View>
                <Pressable
                  style={[s.gradSetBtn, !dirty && s.gradSetBtnDisabled]}
                  onPress={dirty ? saveGradient : undefined}>
                  <Text style={s.gradSetBtnText}>{dirty ? 'Save gradient' : 'Saved'}</Text>
                </Pressable>
              </View>
            );
          }

          if (item._type === 'channel-section') {
            return (
              <View>
                <Text style={s.sectionTitle}>CHANNELS</Text>
                {profile.channels.map(c => (
                  <Pressable
                    key={c.id}
                    style={s.channelRow}
                    onPress={() => onOpenChannel(c.id)}
                    android_ripple={{color: '#ffffff08'}}>
                    <GradientAvatar seed={c.id} size={40} radius={radius.md} />
                    <View style={s.channelRowBody}>
                      <Text style={s.channelName} numberOfLines={1}>#{c.name}</Text>
                    </View>
                    <Text style={s.channelChevron}>›</Text>
                  </Pressable>
                ))}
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
              <Text
                style={item.item.title ? s.postCardContent : s.postCardContentLead}
                numberOfLines={3}>
                {item.item.content}
              </Text>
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
  avatarWrap: {marginBottom: space.sm},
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

  // Gradient identity — collapsed row (tap to reveal the editor)
  gradRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    marginHorizontal: space.md,
    marginTop: space.lg,
    padding: space.md,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
  },
  gradRowText: {flex: 1, minWidth: 0},
  gradRowTitle: {fontSize: typeScale.body, color: colors.textPrimary, fontWeight: weight.semibold},
  gradRowHint: {fontSize: typeScale.caption, color: colors.textMuted, marginTop: 2},
  gradRowChevron: {fontSize: typeScale.heading, color: colors.textMuted},
  gradCardHeader: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'},
  sectionTitleInline: {
    fontSize: typeScale.micro,
    color: colors.textMuted,
    fontWeight: weight.semibold,
    letterSpacing: 0.8,
  },
  gradCollapse: {fontSize: typeScale.label, color: colors.accent, fontWeight: weight.semibold},

  // Gradient identity section
  gradientCard: {
    marginHorizontal: space.md,
    marginTop: space.lg,
    padding: space.lg,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    gap: space.md,
  },
  gradHelp: {fontSize: typeScale.caption, color: colors.textSecondary, lineHeight: 19},
  gradMakerWrap: {marginTop: space.xs},
  gradSetBtn: {
    backgroundColor: colors.accent,
    borderRadius: radius.pill,
    paddingVertical: 12,
    alignItems: 'center',
    marginTop: space.xs,
  },
  gradSetBtnDisabled: {backgroundColor: colors.surfaceHover},
  gradSetBtnText: {color: colors.onAccent, fontSize: typeScale.body, fontWeight: weight.bold},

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

  // Channel rows
  channelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  channelRowBody: {flex: 1, minWidth: 0},
  channelName: {fontSize: typeScale.body, color: colors.textPrimary, fontWeight: weight.semibold},
  channelChevron: {fontSize: typeScale.subheading, color: colors.textMuted},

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
  postCardContentLead: {fontSize: typeScale.body, color: colors.textPrimary, lineHeight: 22, fontWeight: weight.semibold},
  postCardMeta: {fontSize: typeScale.micro, color: colors.textMuted, marginTop: 2},

  empty: {flex: 1, alignItems: 'center', paddingTop: space.xl},
  emptyText: {fontSize: typeScale.body, color: colors.textSecondary},
});
