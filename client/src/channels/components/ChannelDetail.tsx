/**
 * ChannelDetail — the channel's "about" page, reached by tapping the channel title.
 * Shows the name, description, owner (links to their profile), and the invite link
 * (moved here from the message list) with a Share action.
 */
import React, {useState} from 'react';
import {Pressable, ScrollView, Share, StyleSheet, Text, TextInput, View} from 'react-native';
import {nip19} from 'nostr-tools';
import type {Channel, ChannelMetadata} from '../channels';
import {buildInviteLink} from '../invite';
import {GradientAvatar} from '../../ui/GradientAvatar';
import {GradientMaker} from '../../ui/GradientMaker';
import {gradientFromSeed, type GradientSpec} from '../../media/gradient';
import {colors, space, radius, type as typeScale, weight} from '../../ui/theme';

export interface ChannelDetailProps {
  channel: Channel;
  /** Open the owner's profile. */
  onOpenOwner?: (pubkey: string) => void;
  /** Whether the viewer owns this channel (unlocks the editable settings). */
  isOwner?: boolean;
  /** Persist edited channel metadata (republishes the 30311 definition). */
  onSaveChannel?: (meta: ChannelMetadata) => void;
}

function shortNpub(pubkey: string): string {
  try {
    const npub = nip19.npubEncode(pubkey);
    return `${npub.slice(0, 12)}…${npub.slice(-4)}`;
  } catch {
    return pubkey.slice(0, 12);
  }
}

export function ChannelDetail({channel, onOpenOwner, isOwner, onSaveChannel}: ChannelDetailProps): React.JSX.Element {
  const inviteLink = buildInviteLink(channel.id);

  // Editable fields (owner only). Seeded from the (possibly stale) channel prop.
  const [name, setName] = useState(channel.name);
  const [about, setAbout] = useState(channel.about ?? '');
  const [grad, setGrad] = useState<GradientSpec>(channel.gradient ?? gradientFromSeed(channel.id));
  const [gradOpen, setGradOpen] = useState(false);
  // Locally-tracked saved gradient so the header preview updates immediately on Save — the `channel`
  // prop stays stale until the republished 30311 round-trips back through the relay.
  const [savedGradient, setSavedGradient] = useState<GradientSpec | undefined>(channel.gradient);

  const shareInvite = (): void => {
    void Share.share({message: inviteLink, title: `Join ${channel.name}`});
  };

  const save = (): void => {
    setSavedGradient(grad);
    setGradOpen(false);
    onSaveChannel?.({name: name.trim() || channel.name, about: about.trim() || undefined, gradient: grad});
  };

  const headerGradient = savedGradient ?? channel.gradient;

  return (
    <ScrollView style={s.root} contentContainerStyle={s.content}>
      <View style={s.header}>
        <GradientAvatar gradient={headerGradient} seed={channel.id} size={72} radius={radius.lg} />
        {!isOwner && <Text style={s.name}>{channel.name}</Text>}
      </View>

      {isOwner && onSaveChannel ? (
        <>
          <Text style={s.sectionLabel}>NAME</Text>
          <TextInput
            style={s.input}
            value={name}
            onChangeText={setName}
            placeholder="Channel name"
            placeholderTextColor={colors.textMuted}
          />

          <Text style={s.sectionLabel}>ABOUT</Text>
          <TextInput
            style={[s.input, s.inputMultiline]}
            value={about}
            onChangeText={setAbout}
            placeholder="Describe this channel"
            placeholderTextColor={colors.textMuted}
            multiline
          />

          <Text style={s.sectionLabel}>IDENTITY GRADIENT</Text>
          {!gradOpen ? (
            <Pressable
              style={s.gradRow}
              onPress={() => {
                setGrad(savedGradient ?? channel.gradient ?? gradientFromSeed(channel.id));
                setGradOpen(true);
              }}>
              <GradientAvatar gradient={grad} seed={channel.id} size={40} radius={radius.md} />
              <View style={s.gradRowText}>
                <Text style={s.gradRowTitle}>Channel gradient</Text>
                <Text style={s.gradRowHint}>Tap to edit how people recognize this channel</Text>
              </View>
              <Text style={s.gradRowChevron}>›</Text>
            </Pressable>
          ) : (
            <View style={s.gradientCard}>
              <GradientMaker value={grad} onChange={setGrad} previewSize={120} />
            </View>
          )}

          <Pressable style={s.saveBtn} onPress={save}>
            <Text style={s.saveBtnText}>Save</Text>
          </Pressable>
        </>
      ) : (
        channel.about ? (
          <Text style={s.about}>{channel.about}</Text>
        ) : (
          <Text style={s.aboutMuted}>No description.</Text>
        )
      )}

      {/* Owner */}
      <Text style={s.sectionLabel}>OWNER</Text>
      <Pressable style={s.ownerRow} onPress={onOpenOwner ? () => onOpenOwner(channel.owner) : undefined}>
        <Text style={s.ownerNpub}>{shortNpub(channel.owner)}</Text>
        {onOpenOwner && <Text style={s.ownerChevron}>View profile ›</Text>}
      </Pressable>

      {/* Invite link */}
      <Text style={s.sectionLabel}>INVITE LINK</Text>
      <View style={s.inviteCard}>
        <Text style={s.inviteLink} selectable numberOfLines={3}>{inviteLink}</Text>
        <View style={s.inviteActions}>
          <Pressable style={s.shareBtn} onPress={shareInvite}>
            <Text style={s.shareBtnText}>Share ↗</Text>
          </Pressable>
        </View>
      </View>
    </ScrollView>
  );
}

const s = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  content: {padding: space.lg, paddingBottom: space.xl},
  header: {alignItems: 'center', gap: space.md, marginBottom: space.md},
  name: {color: colors.textPrimary, fontSize: typeScale.title, fontWeight: weight.bold, textAlign: 'center'},
  input: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    color: colors.textPrimary,
    fontSize: typeScale.body,
  },
  inputMultiline: {minHeight: 80, textAlignVertical: 'top'},
  gradRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    padding: space.md,
  },
  gradRowText: {flex: 1, minWidth: 0},
  gradRowTitle: {color: colors.textPrimary, fontSize: typeScale.body, fontWeight: weight.semibold},
  gradRowHint: {color: colors.textMuted, fontSize: typeScale.caption, marginTop: 2},
  gradRowChevron: {color: colors.accent, fontSize: typeScale.subheading},
  gradientCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.md,
  },
  saveBtn: {
    backgroundColor: colors.accent,
    borderRadius: radius.md,
    paddingVertical: space.md,
    alignItems: 'center',
    marginTop: space.lg,
  },
  saveBtnText: {color: colors.onAccent, fontSize: typeScale.body, fontWeight: weight.bold},
  about: {color: colors.textPrimary, fontSize: typeScale.body, lineHeight: 24, marginTop: space.md},
  aboutMuted: {color: colors.textMuted, fontSize: typeScale.body, marginTop: space.md, fontStyle: 'italic'},
  sectionLabel: {
    color: colors.textMuted,
    fontSize: typeScale.micro,
    fontWeight: weight.semibold,
    letterSpacing: 0.8,
    marginTop: space.xl,
    marginBottom: space.sm,
  },
  ownerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    paddingHorizontal: space.md,
    paddingVertical: space.md,
  },
  ownerNpub: {color: colors.textPrimary, fontSize: typeScale.body, fontFamily: 'monospace'},
  ownerChevron: {color: colors.accent, fontSize: typeScale.label, fontWeight: weight.semibold},
  inviteCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    padding: space.md,
    borderWidth: 1,
    borderColor: colors.borderLight,
  },
  inviteLink: {fontSize: typeScale.caption, color: colors.textSecondary, fontFamily: 'monospace', lineHeight: 18},
  inviteActions: {flexDirection: 'row', marginTop: space.md},
  shareBtn: {
    backgroundColor: colors.accent,
    borderRadius: radius.sm,
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
  },
  shareBtnText: {fontSize: typeScale.label, color: colors.onAccent, fontWeight: weight.bold},
});
