/**
 * ChannelDetail — the channel's "about" page, reached by tapping the channel title.
 * Shows the name, description, owner (links to their profile), and the invite link
 * (moved here from the message list) with a Share action.
 *
 * Owners edit the channel through the shared EditChannelModal — the exact same sheet a
 * private channel's admin gets, minus the membership toggles that don't apply to a public
 * NIP-53 channel — so the "Edit channel" experience is identical across channel types.
 */
import React, {useState} from 'react';
import {Pressable, ScrollView, Share, StyleSheet, Text, View} from 'react-native';
import {nip19} from 'nostr-tools';
import type {Channel, ChannelMetadata} from '../channels';
import {buildInviteLink} from '../invite';
import {GradientAvatar} from '../../ui/GradientAvatar';
import {EditChannelModal} from './EditChannelModal';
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
  const [editOpen, setEditOpen] = useState(false);
  // Optimistic copy of the just-saved metadata so the header/about update immediately — the
  // `channel` prop stays stale until the republished 30311 round-trips back through the relay.
  const [saved, setSaved] = useState<ChannelMetadata | null>(null);

  const name = saved?.name ?? channel.name;
  const about = saved ? saved.about : channel.about;
  const headerGradient = saved?.gradient ?? channel.gradient;

  const shareInvite = (): void => {
    void Share.share({message: inviteLink, title: `Join ${name}`});
  };

  return (
    <ScrollView style={s.root} contentContainerStyle={s.content}>
      <View style={s.header}>
        <GradientAvatar gradient={headerGradient} seed={channel.id} size={72} radius={radius.lg} />
        <Text style={s.name}>{name}</Text>
      </View>

      {about ? (
        <Text style={s.about}>{about}</Text>
      ) : (
        <Text style={s.aboutMuted}>No description.</Text>
      )}

      {isOwner && onSaveChannel && (
        <Pressable style={s.editBtn} onPress={() => setEditOpen(true)} accessibilityLabel="edit-channel">
          <Text style={s.editBtnText}>Edit channel</Text>
        </Pressable>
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

      {onSaveChannel && (
        <EditChannelModal
          visible={editOpen}
          variant="channel"
          initial={{name: channel.name, about: channel.about, gradient: channel.gradient, seed: channel.id}}
          onClose={() => setEditOpen(false)}
          onSave={vals => {
            const meta: ChannelMetadata = {name: vals.name, about: vals.about, gradient: vals.gradient};
            setSaved(meta);
            onSaveChannel(meta);
          }}
        />
      )}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  content: {padding: space.lg, paddingBottom: space.xl},
  header: {alignItems: 'center', gap: space.md, marginBottom: space.md},
  name: {color: colors.textPrimary, fontSize: typeScale.title, fontWeight: weight.bold, textAlign: 'center'},
  about: {color: colors.textPrimary, fontSize: typeScale.body, lineHeight: 24, marginTop: space.md},
  aboutMuted: {color: colors.textMuted, fontSize: typeScale.body, marginTop: space.md, fontStyle: 'italic'},
  editBtn: {
    backgroundColor: colors.accent,
    borderRadius: radius.md,
    paddingVertical: space.md,
    alignItems: 'center',
    marginTop: space.lg,
  },
  editBtnText: {color: colors.onAccent, fontSize: typeScale.body, fontWeight: weight.bold},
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
