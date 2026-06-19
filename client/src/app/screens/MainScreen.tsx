/**
 * MainScreen — the enrolled, unlocked app (PLAN.md §2, §3.4, §3.7).
 *
 * Tabs: Feed | Channels | Messages | Moderation Log.
 * Feed: post composer, sort/tag controls, vote on posts, tap to open thread.
 * Channels: list channels, create new channel, open channel for reading/broadcasting.
 * Messages: DM inbox and conversation view.
 */
import React, {useState} from 'react';
import {
  FlatList,
  Image,
  Pressable,
  SafeAreaView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
// @ts-ignore — PNG asset, no type declaration needed
import RamLogo from '../../../assets/ram.png';
import {describeConnection, isOnline, type ConnectionState} from '../../connection';
import type {Feed, FeedItem} from '../../feed/feed';
import {arrangeFeed, feedTags, type SortMode} from '../../feed/sort';
import {FeedList} from '../../feed/components/FeedList';
import {Composer} from '../../feed/components/Composer';
import {SortTabs} from '../../feed/components/SortTabs';
import {TagBar} from '../../feed/components/TagBar';
import {ThreadView} from '../../feed/components/ThreadView';
import type {CommentNode} from '../../feed/thread';
import type {VoteDirection} from '../../feed/voting';
import type {Conversation} from '../../dm/conversations';
import {InboxList} from '../../dm/components/InboxList';
import {ConversationView} from '../../dm/components/ConversationView';
import {ModerationLogList} from './ModerationLogList';
import type {Channel, ChannelMetadata} from '../../channels/channels';
import {ChannelView} from '../../channels/components/ChannelView';
import {CreateChannel} from '../../channels/components/CreateChannel';
import type {Event} from 'nostr-tools/pure';

type Tab = 'feed' | 'channels' | 'messages' | 'log';

export interface MainScreenProps {
  feed: Feed;
  inbox: Conversation[];
  channels: Channel[];
  connection: ConnectionState;
  onUserActivity?: () => void;
  onSubmit: (content: string, tags: string[]) => void;
  onSendDm: (peer: string, text: string) => void;
  onVote: (postId: string, authorPubkey: string, direction: VoteDirection) => void;
  onCreateChannel: (meta: ChannelMetadata) => void;
  onPostToChannel: (channelId: string, content: string) => void;
  onGetThread: (postId: string) => CommentNode[];
  onGetChannelMessages: (channelId: string) => Event[];
}

export function MainScreen({
  feed,
  inbox,
  channels,
  connection,
  onUserActivity,
  onSubmit,
  onSendDm,
  onVote,
  onCreateChannel,
  onPostToChannel,
  onGetThread,
  onGetChannelMessages,
}: MainScreenProps): React.JSX.Element {
  const [tab, setTab] = useState<Tab>('feed');
  const [sort, setSort] = useState<SortMode>('hot');
  const [tag, setTag] = useState<string | null>(null);

  // Feed: open post for thread view
  const [openPost, setOpenPost] = useState<FeedItem | null>(null);

  // Messages: open DM conversation
  const [openPeer, setOpenPeer] = useState<string | null>(null);

  // Channels: open channel or show create form
  const [openChannelId, setOpenChannelId] = useState<string | null>(null);
  const [showCreateChannel, setShowCreateChannel] = useState(false);

  const tags = feedTags(feed.items);
  const arranged = arrangeFeed(feed.items, {tag, sort});
  const openConversation = inbox.find(c => c.peer === openPeer) ?? null;
  const openChannel = channels.find(c => c.id === openChannelId) ?? null;
  const channelMsgs = openChannelId ? onGetChannelMessages(openChannelId) : [];
  const threadNodes: CommentNode[] = openPost ? onGetThread(openPost.id) : [];

  return (
    <SafeAreaView style={styles.root} onTouchStart={onUserActivity}>
      <View style={styles.header}>
        <Image source={RamLogo} style={styles.logo} resizeMode="contain" />
      </View>
      <View style={[styles.banner, isOnline(connection) ? styles.bannerOn : styles.bannerOff]}>
        <Text style={styles.bannerText}>{describeConnection(connection)}</Text>
      </View>
      <View style={styles.tabs}>
        <TabButton label="Feed" active={tab === 'feed'} onPress={() => { setTab('feed'); setOpenPost(null); }} />
        <TabButton label="Channels" active={tab === 'channels'} onPress={() => { setTab('channels'); setOpenChannelId(null); setShowCreateChannel(false); }} />
        <TabButton label="Messages" active={tab === 'messages'} onPress={() => { setTab('messages'); setOpenPeer(null); }} />
        <TabButton label="Log" active={tab === 'log'} onPress={() => setTab('log')} />
      </View>

      {/* ── Feed tab ── */}
      {tab === 'feed' && !openPost && (
        <View style={styles.flex}>
          <Composer onSubmit={onSubmit} />
          <SortTabs sort={sort} onSort={setSort} />
          <TagBar tags={tags} selected={tag} onSelect={setTag} />
          <FeedList
            items={arranged}
            onVote={onVote}
            onItemPress={setOpenPost}
          />
        </View>
      )}
      {tab === 'feed' && openPost && (
        <View style={styles.flex}>
          <View style={styles.threadHeader}>
            <Pressable style={styles.backBtn} onPress={() => setOpenPost(null)}>
              <Text style={styles.backText}>← Back</Text>
            </Pressable>
            <Text style={styles.threadTitle} numberOfLines={1}>{openPost.content}</Text>
          </View>
          <ThreadView nodes={threadNodes} />
        </View>
      )}

      {/* ── Channels tab ── */}
      {tab === 'channels' && !openChannelId && !showCreateChannel && (
        <View style={styles.flex}>
          <View style={styles.channelHeader}>
            <Text style={styles.channelHeading}>Channels</Text>
            <Pressable style={styles.newChannelBtn} onPress={() => setShowCreateChannel(true)}>
              <Text style={styles.newChannelText}>+ New</Text>
            </Pressable>
          </View>
          {channels.length === 0 ? (
            <View style={styles.empty}>
              <Text style={styles.emptyText}>No channels yet. Create one.</Text>
            </View>
          ) : (
            <FlatList
              data={channels}
              keyExtractor={c => c.id}
              renderItem={({item}) => (
                <Pressable style={styles.channelRow} onPress={() => setOpenChannelId(item.id)}>
                  <Text style={styles.channelName}>{item.name}</Text>
                  {item.about ? <Text style={styles.channelAbout}>{item.about}</Text> : null}
                </Pressable>
              )}
            />
          )}
        </View>
      )}
      {tab === 'channels' && showCreateChannel && (
        <View style={styles.flex}>
          <Pressable style={styles.backBtn} onPress={() => setShowCreateChannel(false)}>
            <Text style={styles.backText}>← Cancel</Text>
          </Pressable>
          <CreateChannel
            onCreate={meta => {
              onCreateChannel(meta);
              setShowCreateChannel(false);
            }}
          />
        </View>
      )}
      {tab === 'channels' && openChannelId && openChannel && (
        <View style={styles.flex}>
          <Pressable style={styles.backBtn} onPress={() => setOpenChannelId(null)}>
            <Text style={styles.backText}>← Channels</Text>
          </Pressable>
          <ChannelView
            channel={openChannel}
            messages={channelMsgs}
            isOwner={false}
            onBroadcast={text => onPostToChannel(openChannelId, text)}
          />
        </View>
      )}

      {/* ── Messages tab ── */}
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

      {/* ── Moderation log tab ── */}
      {tab === 'log' && <ModerationLogList log={feed.log} />}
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
  tab: {flex: 1, paddingVertical: 10, alignItems: 'center'},
  tabActive: {borderBottomColor: '#2b5fac', borderBottomWidth: 2},
  tabText: {color: '#8a8a8a', fontSize: 12},
  tabTextActive: {color: '#f2f2f2', fontWeight: '600'},

  // Thread
  threadHeader: {padding: 12, borderBottomColor: '#1a1a1a', borderBottomWidth: 1},
  threadTitle: {color: '#aaa', fontSize: 13, marginTop: 4},
  backBtn: {paddingHorizontal: 14, paddingTop: 10, paddingBottom: 4},
  backText: {color: '#2b5fac', fontSize: 14},

  // Channels
  channelHeader: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 14},
  channelHeading: {color: '#f2f2f2', fontSize: 16, fontWeight: '700'},
  newChannelBtn: {backgroundColor: '#1a2a3a', borderRadius: 6, paddingHorizontal: 12, paddingVertical: 6},
  newChannelText: {color: '#2b5fac', fontSize: 13, fontWeight: '600'},
  channelRow: {padding: 14, borderBottomColor: '#1a1a1a', borderBottomWidth: 1},
  channelName: {color: '#f2f2f2', fontSize: 15, fontWeight: '600'},
  channelAbout: {color: '#8a8a8a', fontSize: 12, marginTop: 2},
  empty: {flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24},
  emptyText: {color: '#8a8a8a', fontSize: 14},
});
