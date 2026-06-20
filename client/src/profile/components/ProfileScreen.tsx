/**
 * ProfileScreen (PLAN.md §3.8 / Step 19). Reached by tapping a post author.
 * Channels listed on top (only discoverable this way), posts below.
 */
import React from 'react';
import {FlatList, Pressable, SafeAreaView, StyleSheet, Text, View} from 'react-native';
import type {Profile} from '../profile';
import type {FeedItem} from '../../feed/feed';
import {colors, space, radius, type as typeScale, weight} from '../../ui/theme';

export interface ProfileScreenProps {
  profile: Profile;
  onOpenChannel: (channelId: string) => void;
  onOpenPost?: (item: FeedItem) => void;
}

function shortNpub(npub: string): string {
  return npub.length > 24 ? `${npub.slice(0, 20)}…` : npub;
}

type ListItem =
  | {_type: 'header-channels'}
  | {_type: 'channel'; id: string; name: string; about?: string}
  | {_type: 'header-posts'}
  | {_type: 'post'; item: FeedItem};

export function ProfileScreen({profile, onOpenChannel, onOpenPost}: ProfileScreenProps): React.JSX.Element {
  const data: ListItem[] = [
    {_type: 'header-channels'},
    ...profile.channels.map(c => ({_type: 'channel' as const, id: c.id, name: c.name, about: c.about})),
    {_type: 'header-posts'},
    ...profile.posts.map(p => ({_type: 'post' as const, item: p})),
  ];

  return (
    <SafeAreaView style={s.root}>
      <View style={s.header}>
        <Text style={s.name}>{profile.name ?? 'Anonymous member'}</Text>
        <Text style={s.npub} numberOfLines={1} selectable>{shortNpub(profile.npub)}</Text>
        {profile.about ? <Text style={s.about}>{profile.about}</Text> : null}
      </View>
      <FlatList
        data={data}
        keyExtractor={(item, i) => {
          if (item._type === 'header-channels' || item._type === 'header-posts') return item._type;
          if (item._type === 'channel') return `ch-${item.id}`;
          return `post-${item.item.id}-${i}`;
        }}
        renderItem={({item}) => {
          if (item._type === 'header-channels') {
            return <Text style={s.sectionTitle}>CHANNELS</Text>;
          }
          if (item._type === 'channel') {
            return (
              <Pressable style={s.row} onPress={() => onOpenChannel(item.id)}>
                <Text style={s.channelName}>{item.name}</Text>
                {item.about ? <Text style={s.rowSub}>{item.about}</Text> : null}
              </Pressable>
            );
          }
          if (item._type === 'header-posts') {
            return <Text style={s.sectionTitle}>POSTS</Text>;
          }
          // post
          return (
            <Pressable style={s.row} onPress={onOpenPost ? () => onOpenPost(item.item) : undefined}>
              {item.item.title ? <Text style={s.postTitle}>{item.item.title}</Text> : null}
              <Text style={s.postContent} numberOfLines={2}>{item.item.content}</Text>
            </Pressable>
          );
        }}
      />
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  header: {padding: space.lg, borderBottomWidth: 1, borderBottomColor: colors.border},
  name: {color: colors.textPrimary, fontSize: typeScale.heading, fontWeight: weight.bold},
  npub: {color: colors.textMuted, fontSize: typeScale.caption, marginTop: 4},
  about: {color: colors.textSecondary, fontSize: typeScale.body, marginTop: space.sm},
  sectionTitle: {
    fontSize: typeScale.micro,
    color: colors.textMuted,
    fontWeight: weight.semibold,
    letterSpacing: 0.8,
    paddingHorizontal: space.md,
    paddingTop: space.lg,
    paddingBottom: space.xs,
  },
  row: {paddingHorizontal: space.md, paddingVertical: space.md, borderBottomWidth: 1, borderBottomColor: colors.border},
  channelName: {color: colors.link, fontSize: typeScale.body, fontWeight: weight.semibold},
  rowSub: {color: colors.textSecondary, fontSize: typeScale.caption, marginTop: 2},
  postTitle: {color: colors.textPrimary, fontSize: typeScale.body, fontWeight: weight.semibold, marginBottom: 2},
  postContent: {color: colors.textSecondary, fontSize: typeScale.label, lineHeight: 18},
});
