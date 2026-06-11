/**
 * ProfileScreen (PLAN.md §3.8 / Step 19). Reached by tapping a post author. Shows metadata
 * and the channels they own — the only place channels are discoverable.
 */
import React from 'react';
import {FlatList, Pressable, SafeAreaView, StyleSheet, Text, View} from 'react-native';
import type {Profile} from '../profile';

export interface ProfileScreenProps {
  profile: Profile;
  onOpenChannel: (channelId: string) => void;
}

export function ProfileScreen({profile, onOpenChannel}: ProfileScreenProps): React.JSX.Element {
  return (
    <SafeAreaView style={styles.root}>
      <View style={styles.header}>
        <Text style={styles.name}>{profile.name ?? 'Anonymous member'}</Text>
        <Text style={styles.npub} numberOfLines={1}>
          {profile.npub}
        </Text>
        {profile.about ? <Text style={styles.about}>{profile.about}</Text> : null}
      </View>
      <Text style={styles.sectionTitle}>Channels</Text>
      {profile.channels.length === 0 ? (
        <Text style={styles.empty}>No channels.</Text>
      ) : (
        <FlatList
          data={profile.channels}
          keyExtractor={c => c.id}
          renderItem={({item}) => (
            <Pressable style={styles.channel} onPress={() => onOpenChannel(item.id)}>
              <Text style={styles.channelName}>{item.name}</Text>
              {item.about ? <Text style={styles.channelAbout}>{item.about}</Text> : null}
            </Pressable>
          )}
        />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: '#0b0b0b'},
  header: {padding: 16},
  name: {color: '#f2f2f2', fontSize: 20, fontWeight: '700'},
  npub: {color: '#7a7a7a', fontSize: 12, marginTop: 4},
  about: {color: '#bbbbbb', fontSize: 14, marginTop: 8},
  sectionTitle: {color: '#8a8a8a', fontSize: 12, fontWeight: '600', paddingHorizontal: 16, paddingVertical: 8},
  channel: {paddingHorizontal: 16, paddingVertical: 12, borderTopColor: '#181818', borderTopWidth: 1},
  channelName: {color: '#9ecbff', fontSize: 15},
  channelAbout: {color: '#8a8a8a', fontSize: 12, marginTop: 2},
  empty: {color: '#8a8a8a', fontSize: 13, padding: 16},
});
