/**
 * MainScreen — the enrolled, unlocked app (PLAN.md §2, §3.4). Two tabs (Feed / Moderation
 * Log), the composer on the feed tab, and a connection banner (the feed reads from cache,
 * so it shows even while offline).
 */
import React, {useState} from 'react';
import {Image, Pressable, SafeAreaView, StyleSheet, Text, View} from 'react-native';
// @ts-ignore — PNG asset, no type declaration needed
import RamLogo from '../../../assets/ram.png';
import {describeConnection, isOnline, type ConnectionState} from '../../connection';
import type {Feed} from '../../feed/feed';
import {arrangeFeed, feedTags, type SortMode} from '../../feed/sort';
import {FeedList} from '../../feed/components/FeedList';
import {Composer} from '../../feed/components/Composer';
import {SortTabs} from '../../feed/components/SortTabs';
import {TagBar} from '../../feed/components/TagBar';
import type {Conversation} from '../../dm/conversations';
import {InboxList} from '../../dm/components/InboxList';
import {ConversationView} from '../../dm/components/ConversationView';
import {ModerationLogList} from './ModerationLogList';

type Tab = 'feed' | 'log' | 'messages';

export interface MainScreenProps {
  feed: Feed;
  inbox: Conversation[];
  connection: ConnectionState;
  onSubmit: (content: string, tags: string[]) => void;
  onSendDm: (peer: string, text: string) => void;
}

export function MainScreen({
  feed,
  inbox,
  connection,
  onSubmit,
  onSendDm,
}: MainScreenProps): React.JSX.Element {
  const [tab, setTab] = useState<Tab>('feed');
  const [sort, setSort] = useState<SortMode>('hot');
  const [tag, setTag] = useState<string | null>(null);
  const [openPeer, setOpenPeer] = useState<string | null>(null);

  const tags = feedTags(feed.items);
  const arranged = arrangeFeed(feed.items, {tag, sort});
  const openConversation = inbox.find(c => c.peer === openPeer) ?? null;

  return (
    <SafeAreaView style={styles.root}>
      <View style={styles.header}>
        <Image source={RamLogo} style={styles.logo} resizeMode="contain" />
      </View>
      <View style={[styles.banner, isOnline(connection) ? styles.bannerOn : styles.bannerOff]}>
        <Text style={styles.bannerText}>{describeConnection(connection)}</Text>
      </View>
      <View style={styles.tabs}>
        <TabButton label="Feed" active={tab === 'feed'} onPress={() => setTab('feed')} />
        <TabButton label="Messages" active={tab === 'messages'} onPress={() => setTab('messages')} />
        <TabButton
          label="Moderation Log"
          active={tab === 'log'}
          onPress={() => setTab('log')}
        />
      </View>
      {tab === 'feed' && (
        <View style={styles.flex}>
          <Composer onSubmit={onSubmit} />
          <SortTabs sort={sort} onSort={setSort} />
          <TagBar tags={tags} selected={tag} onSelect={setTag} />
          <FeedList items={arranged} />
        </View>
      )}
      {tab === 'log' && <ModerationLogList log={feed.log} />}
      {tab === 'messages' &&
        (openConversation ? (
          <ConversationView
            conversation={openConversation}
            selfPubkey=""
            onSend={text => onSendDm(openConversation.peer, text)}
          />
        ) : (
          <InboxList conversations={inbox} onOpen={setOpenPeer} />
        ))}
    </SafeAreaView>
  );
}

function TabButton({
  label,
  active,
  onPress,
}: {
  label: string;
  active: boolean;
  onPress: () => void;
}): React.JSX.Element {
  return (
    <Pressable style={[styles.tab, active && styles.tabActive]} onPress={onPress}>
      <Text style={[styles.tabText, active && styles.tabTextActive]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: '#0b0b0b'},
  header: {paddingHorizontal: 14, paddingVertical: 8, flexDirection: 'row', alignItems: 'center'},
  logo: {height: 32, width: 53},
  flex: {flex: 1},
  banner: {paddingVertical: 4, alignItems: 'center'},
  bannerOn: {backgroundColor: '#14361f'},
  bannerOff: {backgroundColor: '#3a1f1f'},
  bannerText: {fontSize: 11, color: '#cfcfcf'},
  tabs: {flexDirection: 'row', borderBottomColor: '#222', borderBottomWidth: 1},
  tab: {flex: 1, paddingVertical: 12, alignItems: 'center'},
  tabActive: {borderBottomColor: '#2b5fac', borderBottomWidth: 2},
  tabText: {color: '#8a8a8a', fontSize: 14},
  tabTextActive: {color: '#f2f2f2', fontWeight: '600'},
});
