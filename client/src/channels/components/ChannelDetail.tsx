/**
 * ChannelDetail — the channel's "about" page, reached by tapping the channel title.
 * Shows the name, description, owner (links to their profile), and the invite link
 * (moved here from the message list) with a Share action.
 */
import React, {useState} from 'react';
import {Pressable, Share, StyleSheet, Text, View} from 'react-native';
import {nip19} from 'nostr-tools';
import type {Channel} from '../channels';
import {buildInviteLink} from '../invite';
import {colors, space, radius, type as typeScale, weight} from '../../ui/theme';

export interface ChannelDetailProps {
  channel: Channel;
  /** Open the owner's profile. */
  onOpenOwner?: (pubkey: string) => void;
}

function shortNpub(pubkey: string): string {
  try {
    const npub = nip19.npubEncode(pubkey);
    return `${npub.slice(0, 12)}…${npub.slice(-4)}`;
  } catch {
    return pubkey.slice(0, 12);
  }
}

export function ChannelDetail({channel, onOpenOwner}: ChannelDetailProps): React.JSX.Element {
  const [copied, setCopied] = useState(false);
  const inviteLink = buildInviteLink(channel.id);

  const shareInvite = (): void => {
    void Share.share({message: inviteLink, title: `Join ${channel.name}`});
  };

  return (
    <View style={s.root}>
      <Text style={s.name}>{channel.name}</Text>

      {channel.about ? (
        <Text style={s.about}>{channel.about}</Text>
      ) : (
        <Text style={s.aboutMuted}>No description.</Text>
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
    </View>
  );
}

const s = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg, padding: space.lg},
  name: {color: colors.textPrimary, fontSize: typeScale.title, fontWeight: weight.bold},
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
