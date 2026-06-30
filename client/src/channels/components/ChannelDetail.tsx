/**
 * ChannelDetail — the channel detail bottom-sheet content, reached by tapping the channel title.
 *
 * Re-skinned to the Stiq "Channel detail sheet" handoff (Overlay A): a centered header
 * (72px identity avatar shaped by channel type, name, "{Type} · {members}", about), an
 * owner/admin-only "Edit channel" card (name / colour / reactions), a groups-only Members
 * roster card, and an actions block (mute toggle + a relationship-dependent destructive
 * button). The slide-up scrim + grabber handle are supplied by the parent Modal.
 *
 * All existing props and behaviors are preserved (edit name/about/gradient/reactions, mute,
 * delete, open owner, share invite). New optional props (channelType, members, relationship,
 * onLeave/onFollow, canEdit) are backward-compatible and default to the prior behavior.
 */
import React, {useEffect, useState} from 'react';
import {Alert, Pressable, ScrollView, Share, StyleSheet, Switch, Text, TextInput, View} from 'react-native';
import {chMuteId, isSourceMuted, toggleMute} from '../../notifications/notifications';
import {nip19} from 'nostr-tools';
import type {Channel, ChannelMetadata} from '../channels';
import {buildInviteLink} from '../invite';
import {GradientAvatar, type AvatarShape} from '../../ui/GradientAvatar';
import {GradientMaker} from '../../ui/GradientMaker';
import {gradientFromSeed, type GradientSpec} from '../../media/gradient';
import {colors, radius} from '../../ui/theme';

/** The viewer's relationship to the channel — drives the destructive action's label. */
export type ChannelRelationship = 'owner' | 'group' | 'following' | 'none';

/** A member shown in the groups-only roster. */
export interface ChannelMember {
  pubkey: string;
  /** Display name (falls back to a short npub when absent). */
  name?: string;
  gradient?: GradientSpec;
  /** Role pill text: "Owner" / "Admin". Absent = no pill. */
  role?: string;
}

export interface ChannelDetailProps {
  channel: Channel;
  /** Open the owner's profile. */
  onOpenOwner?: (pubkey: string) => void;
  /** Whether the viewer owns this channel (unlocks the editable settings). */
  isOwner?: boolean;
  /**
   * Whether the viewer may edit channel settings (name/colour/reactions). Owner or admin.
   * Defaults to `isOwner` for backward compatibility.
   */
  canEdit?: boolean;
  /** Persist edited channel metadata (republishes the 30311 definition). */
  onSaveChannel?: (meta: ChannelMetadata) => void;
  /** Owner action: delete this channel (NIP-09). Absent hides the button. */
  onDeleteChannel?: () => void;
  /**
   * Channel kind — drives the avatar shape and the "{Type}" sub-line.
   * 'public' → rounded square, 'private' → diamond, 'group' → hexagon.
   * Defaults to 'public'.
   */
  channelType?: 'public' | 'private' | 'group';
  /** Member roster — shown only for groups. */
  members?: ChannelMember[];
  /** Total member count for the header sub-line and the "Members · N" eyebrow. */
  memberCount?: number;
  /**
   * The viewer's relationship — picks the destructive button label:
   * 'owner' → Delete channel · 'group' → Leave group · 'following' → Leave channel · 'none' → Follow channel.
   * Defaults to 'owner' when `isOwner`, else 'none'.
   */
  relationship?: ChannelRelationship;
  /** Leave a group / unfollow a channel. */
  onLeave?: () => void;
  /** Follow a channel you don't yet follow. */
  onFollow?: () => void;
}

/**
 * Split a string of emojis into individual reactions. Prefers grapheme segmentation (keeps
 * multi-codepoint emoji like ❤️ and ZWJ sequences intact); falls back to code-point splitting
 * on runtimes without Intl.Segmenter. Accepts both packed ("👍🔥🙏") and space-separated input.
 */
function splitEmojis(input: string): string[] {
  const trimmed = input.replace(/\s+/g, ' ').trim();
  if (!trimmed) return [];
  const Seg = (Intl as unknown as {Segmenter?: new (l?: string, o?: {granularity: string}) => {segment: (s: string) => Iterable<{segment: string}>}}).Segmenter;
  if (Seg) {
    return [...new Seg(undefined, {granularity: 'grapheme'}).segment(trimmed)]
      .map(s => s.segment)
      .filter(g => g.trim());
  }
  return Array.from(trimmed).filter(g => g.trim());
}

function shortNpub(pubkey: string): string {
  try {
    const npub = nip19.npubEncode(pubkey);
    return `${npub.slice(0, 12)}…${npub.slice(-4)}`;
  } catch {
    return pubkey.slice(0, 12);
  }
}

const SHAPE_BY_TYPE: Record<NonNullable<ChannelDetailProps['channelType']>, AvatarShape> = {
  public: 'square',
  private: 'diamond',
  group: 'hexagon',
};

const TYPE_LABEL: Record<NonNullable<ChannelDetailProps['channelType']>, string> = {
  public: 'Public',
  private: 'Private',
  group: 'Group chat',
};

const LEAVE_LABEL: Record<ChannelRelationship, string> = {
  owner: 'Delete channel',
  group: 'Leave group',
  following: 'Leave channel',
  none: 'Follow channel',
};

export function ChannelDetail({
  channel,
  onOpenOwner,
  isOwner,
  canEdit,
  onSaveChannel,
  onDeleteChannel,
  channelType = 'public',
  members = [],
  memberCount,
  relationship,
  onLeave,
  onFollow,
}: ChannelDetailProps): React.JSX.Element {
  const inviteLink = buildInviteLink(channel.id);
  const muteId = chMuteId(channel.id);
  const [muted, setMuted] = useState(false);
  useEffect(() => { void isSourceMuted(muteId).then(setMuted); }, [muteId]);
  const handleMuteToggle = (): void => { void toggleMute(muteId).then(setMuted); };

  // Editable fields (owner/admin only). Seeded from the (possibly stale) channel prop.
  const [name, setName] = useState(channel.name);
  const [about, setAbout] = useState(channel.about ?? '');
  const [grad, setGrad] = useState<GradientSpec>(channel.gradient ?? gradientFromSeed(channel.id));
  const [reactionsText, setReactionsText] = useState((channel.reactions ?? []).join(' '));
  // Locally-tracked saved gradient so the header preview updates immediately on edit — the
  // `channel` prop stays stale until the republished 30311 round-trips back through the relay.
  const [savedGradient, setSavedGradient] = useState<GradientSpec | undefined>(channel.gradient);

  const editable = canEdit ?? !!isOwner;
  const showEdit = editable && !!onSaveChannel;
  // The edit form (name + colour picker + reactions) is tall, so it collapses by default to keep
  // the detail sheet compact — tap the eyebrow to expand. Available for every editable channel type.
  const [editExpanded, setEditExpanded] = useState(false);
  const showMembers = channelType === 'group';
  const rel: ChannelRelationship = relationship ?? (isOwner ? 'owner' : 'none');

  const headerGradient = savedGradient ?? channel.gradient;
  const shape = SHAPE_BY_TYPE[channelType];
  const count = memberCount ?? (members.length || undefined);
  const headerSub = count != null ? `${TYPE_LABEL[channelType]} · ${count} members` : TYPE_LABEL[channelType];

  // Persist edits immediately on change so the sheet has no separate Save button (matching the
  // handoff, where edits are live overrides). Pushes the full current metadata each time.
  const pushEdit = (next: Partial<ChannelMetadata>): void => {
    const meta: ChannelMetadata = {
      name: name.trim() || channel.name,
      about: about.trim() || undefined,
      gradient: grad,
      reactions: splitEmojis(reactionsText),
      ...next,
    };
    onSaveChannel?.(meta);
  };

  const onNameChange = (v: string): void => { setName(v); pushEdit({name: v.trim() || channel.name}); };
  const onGradChange = (g: GradientSpec): void => { setGrad(g); setSavedGradient(g); pushEdit({gradient: g}); };
  const onReactionsChange = (v: string): void => { setReactionsText(v); pushEdit({reactions: splitEmojis(v)}); };

  const shareInvite = (): void => {
    void Share.share({message: inviteLink, title: `Join ${channel.name}`});
  };

  const confirmDelete = (): void => {
    Alert.alert('Delete channel?', 'This removes the channel for everyone. It can\'t be undone.', [
      {text: 'Cancel', style: 'cancel'},
      {text: 'Delete', style: 'destructive', onPress: () => onDeleteChannel?.()},
    ]);
  };

  const handleLeavePress = (): void => {
    if (rel === 'owner') confirmDelete();
    else if (rel === 'none') onFollow?.();
    else onLeave?.();
  };

  // The destructive/relationship button is shown when its action is actually wired.
  const hasLeaveAction =
    (rel === 'owner' && !!onDeleteChannel) ||
    (rel === 'none' && !!onFollow) ||
    ((rel === 'group' || rel === 'following') && !!onLeave);

  return (
    <ScrollView style={s.root} contentContainerStyle={s.content} showsVerticalScrollIndicator={false}>
      {/* ── Header ── */}
      <View style={s.header}>
        <GradientAvatar gradient={headerGradient} seed={channel.id} size={72} shape={shape} style={s.headerAvatar} />
        <Text style={s.name}>{channel.name}</Text>
        <Text style={s.headerSub}>{headerSub}</Text>
        {!!channel.about && <Text style={s.about}>{channel.about}</Text>}
      </View>

      {/* ── Edit channel (owner / admin) — collapsible ── */}
      {showEdit && (
        <View style={s.card}>
          <Pressable
            style={s.collapseHead}
            onPress={() => setEditExpanded(e => !e)}
            accessibilityLabel={editExpanded ? 'collapse edit channel' : 'expand edit channel'}>
            <Text style={s.eyebrowFlush}>EDIT CHANNEL</Text>
            <Text style={s.collapseChevron}>{editExpanded ? '▴' : '▾'}</Text>
          </Pressable>

          {editExpanded && (
            <View style={s.collapseBody}>
              <Text style={s.fieldLabel}>Name</Text>
              <TextInput
                style={s.input}
                value={name}
                onChangeText={onNameChange}
                placeholder="Channel name"
                placeholderTextColor={colors.textMuted}
              />

              <Text style={[s.fieldLabel, s.fieldLabelGap]}>Colour</Text>
              <GradientMaker value={grad} onChange={onGradChange} previewSize={76} />

              <Text style={[s.fieldLabel, s.fieldLabelGap]}>Reactions</Text>
              <TextInput
                style={[s.input, s.emojiInput]}
                value={reactionsText}
                onChangeText={onReactionsChange}
                placeholder="Add emoji — e.g. 👍 ❤️ 🎉"
                placeholderTextColor={colors.textMuted}
                autoCapitalize="none"
                autoCorrect={false}
              />
              <Text style={s.helper}>
                Each emoji becomes a reaction on every post in this channel. Leave empty for no reactions.
              </Text>
            </View>
          )}
        </View>
      )}

      {/* ── Members (groups only) ── */}
      {showMembers && (
        <View style={s.card}>
          <Text style={s.eyebrow}>MEMBERS · {count ?? members.length}</Text>
          <View style={s.roster}>
            {members.map(mb => {
              const isYou = !!isOwner && mb.pubkey === channel.owner;
              return (
                <Pressable
                  key={mb.pubkey}
                  style={s.memberRow}
                  onPress={onOpenOwner ? () => onOpenOwner(mb.pubkey) : undefined}>
                  <GradientAvatar gradient={mb.gradient} seed={mb.pubkey} size={32} shape="circle" style={s.memberAvatar} />
                  <View style={s.memberText}>
                    <Text style={s.memberName} numberOfLines={1}>{mb.name || shortNpub(mb.pubkey)}</Text>
                    <Text style={s.memberNpub} numberOfLines={1}>{shortNpub(mb.pubkey)}</Text>
                  </View>
                  {isYou && <Text style={s.youTag}>you</Text>}
                  {!!mb.role && <Text style={s.rolePill}>{mb.role}</Text>}
                </Pressable>
              );
            })}
          </View>
          {count != null && count > members.length && (
            <Text style={s.moreLink}>+ {count - members.length} more members</Text>
          )}
        </View>
      )}

      {/* ── Owner profile (preserved behavior — broadcast channels are owner-voiced) ── */}
      {!showMembers && onOpenOwner && (
        <Pressable style={s.linkRow} onPress={() => onOpenOwner(channel.owner)}>
          <Text style={s.linkRowLabel}>{shortNpub(channel.owner)}</Text>
          <Text style={s.linkRowAction}>View profile ›</Text>
        </Pressable>
      )}

      {/* ── Invite link (preserved behavior) ── */}
      <View style={s.card}>
        <Text style={s.eyebrow}>INVITE LINK</Text>
        <Text style={s.inviteLink} selectable numberOfLines={3}>{inviteLink}</Text>
        <Pressable style={s.shareBtn} onPress={shareInvite}>
          <Text style={s.shareBtnText}>Share ↗</Text>
        </Pressable>
      </View>

      {/* ── Actions ── */}
      <View style={s.actions}>
        <Pressable style={s.muteRow} onPress={handleMuteToggle}>
          <Text style={s.muteLabel}>🔕 Mute notifications</Text>
          <Switch
            value={muted}
            onValueChange={handleMuteToggle}
            trackColor={{true: colors.accent, false: colors.borderLight}}
            thumbColor={colors.onAccent}
          />
        </Pressable>

        {hasLeaveAction && (
          <Pressable style={s.leaveBtn} onPress={handleLeavePress}>
            <Text style={s.leaveBtnText}>{LEAVE_LABEL[rel]}</Text>
          </Pressable>
        )}
      </View>
    </ScrollView>
  );
}

const s = StyleSheet.create({
  root: {backgroundColor: colors.surface},
  content: {paddingTop: 4, paddingBottom: 18},

  // Header
  header: {alignItems: 'center', paddingHorizontal: 20, paddingBottom: 14},
  headerAvatar: {marginBottom: 12},
  name: {color: colors.textPrimary, fontSize: 21, fontWeight: '700', lineHeight: 26, textAlign: 'center'},
  headerSub: {color: colors.textMuted, fontSize: 13, marginTop: 4, textAlign: 'center'},
  about: {color: colors.textSecondary, fontSize: 14, lineHeight: 21, marginTop: 12, textAlign: 'center'},

  // surface-alt card (Edit / Members / Invite)
  card: {
    marginHorizontal: 16,
    marginBottom: 12,
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 13,
  },
  eyebrow: {
    color: colors.textMuted,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.9,
    textTransform: 'uppercase',
    marginBottom: 9,
  },
  // Collapsible "EDIT CHANNEL" header: eyebrow flush (no bottom margin) + a chevron, tappable row.
  collapseHead: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'},
  eyebrowFlush: {
    color: colors.textMuted,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.9,
    textTransform: 'uppercase',
  },
  collapseChevron: {color: colors.textMuted, fontSize: 13},
  collapseBody: {marginTop: 11},

  // Edit fields
  fieldLabel: {color: colors.textMuted, fontSize: 12, marginBottom: 6},
  fieldLabelGap: {marginTop: 14},
  input: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderLight,
    borderRadius: 9,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: colors.textPrimary,
    fontSize: 15,
  },
  emojiInput: {fontSize: 16, paddingVertical: 9},
  helper: {color: colors.textMuted, fontSize: 11.5, lineHeight: 17, marginTop: 6},

  // Members roster
  roster: {gap: 12},
  memberRow: {flexDirection: 'row', alignItems: 'center', gap: 10},
  memberAvatar: {flexShrink: 0},
  memberText: {flex: 1, minWidth: 0},
  memberName: {color: colors.textPrimary, fontSize: 14, fontWeight: '600', lineHeight: 17},
  memberNpub: {color: colors.link, fontSize: 11, fontFamily: 'monospace', lineHeight: 15},
  youTag: {color: colors.textMuted, fontSize: 11, flexShrink: 0},
  rolePill: {
    color: colors.accent,
    backgroundColor: colors.accentSoft,
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.4,
    textTransform: 'uppercase',
    borderRadius: 999,
    paddingHorizontal: 7,
    paddingVertical: 2,
    overflow: 'hidden',
    flexShrink: 0,
  },
  moreLink: {
    marginTop: 12,
    paddingTop: 11,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    color: colors.accent,
    fontSize: 13,
    fontWeight: '600',
  },

  // Owner profile link row
  linkRow: {
    marginHorizontal: 16,
    marginBottom: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  linkRowLabel: {color: colors.textPrimary, fontSize: 14, fontFamily: 'monospace'},
  linkRowAction: {color: colors.accent, fontSize: 13, fontWeight: '600'},

  // Invite link
  inviteLink: {color: colors.textSecondary, fontSize: 13, fontFamily: 'monospace', lineHeight: 18},
  shareBtn: {
    alignSelf: 'flex-start',
    marginTop: 12,
    backgroundColor: colors.accent,
    borderRadius: radius.sm,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  shareBtnText: {color: colors.onAccent, fontSize: 13, fontWeight: '700'},

  // Actions
  actions: {marginHorizontal: 16, gap: 8},
  muteRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  muteLabel: {color: colors.textPrimary, fontSize: 14},
  leaveBtn: {
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  leaveBtnText: {color: colors.danger, fontSize: 14, fontWeight: '600', textAlign: 'left'},
});
