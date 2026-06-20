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
  TextInput,
  View,
} from 'react-native';
import {colors, space, radius, type as typeScale, weight} from '../../ui/theme';
// @ts-ignore — PNG asset, no type declaration needed
import RamLogo from '../../../assets/ram.png';
import {describeConnection, isOnline, type ConnectionState} from '../../connection';
import type {Feed, FeedItem} from '../../feed/feed';
import {arrangeFeed, feedTags, type SortMode} from '../../feed/sort';
import {FeedList} from '../../feed/components/FeedList';
import {ComposerScreen} from '../../feed/components/ComposerScreen';
import {SortTabs} from '../../feed/components/SortTabs';
import {searchFeed} from '../../feed/search';
import {TagBar} from '../../feed/components/TagBar';
import {ThreadView} from '../../feed/components/ThreadView';
import {CommentComposer} from '../../feed/components/CommentComposer';
import type {CommentNode} from '../../feed/thread';
import type {VoteDirection} from '../../feed/voting';
import type {Conversation} from '../../dm/conversations';
import {InboxList} from '../../dm/components/InboxList';
import {ConversationView} from '../../dm/components/ConversationView';
import type {Channel, ChannelMetadata} from '../../channels/channels';
import {ChannelView} from '../../channels/components/ChannelView';
import {CreateChannel} from '../../channels/components/CreateChannel';
import type {SendStatus} from '../../nostr/outbox';
import type {Event} from 'nostr-tools/pure';
import type {Profile} from '../../profile/profile';
import {ProfileScreen} from '../../profile/components/ProfileScreen';
import {GuideAndLog} from './GuideAndLog';
import type {PinnedCommentHistory} from '../../feed/pinned';

type Tab = 'feed' | 'channels' | 'messages' | 'profile' | 'log';

export interface MainScreenProps {
  feed: Feed;
  inbox: Conversation[];
  channels: Channel[];
  currentUserPubkey: string | null;
  isModerator: boolean;
  sendStatus: ReadonlyMap<string, SendStatus>;
  connection: ConnectionState;
  onUserActivity?: () => void;
  onRetry?: (eventId: string) => void;
  onSubmit: (content: string, tags: string[], title?: string) => void;
  onSendDm: (peer: string, text: string) => void;
  onVote: (postId: string, authorPubkey: string, direction: VoteDirection) => void;
  onCreateChannel: (meta: ChannelMetadata) => void;
  onPostToChannel: (channelId: string, content: string) => void;
  onGetThread: (postId: string) => CommentNode[];
  onGetChannelMessages: (channelId: string) => Event[];
  onComment?: (content: string, rootId: string, rootPubkey: string, rootKind: number, parentId: string, parentPubkey: string, parentKind: number) => void;
  onSetPinnedComment?: (postId: string, postAuthorPubkey: string, postKind: number, content: string) => void;
  onGetProfile?: (pubkey: string) => Profile;
  onGetPinnedHistory?: (postId: string, postAuthor: string) => PinnedCommentHistory;
  onGetGuide?: () => {title: string; content: string} | null;
}

export function MainScreen({
  feed,
  inbox,
  channels,
  currentUserPubkey,
  isModerator,
  sendStatus,
  connection,
  onUserActivity,
  onRetry,
  onSubmit,
  onSendDm,
  onVote,
  onCreateChannel,
  onPostToChannel,
  onGetThread,
  onGetChannelMessages,
  onComment,
  onSetPinnedComment,
  onGetProfile,
  onGetPinnedHistory,
  onGetGuide,
}: MainScreenProps): React.JSX.Element {
  const [tab, setTab] = useState<Tab>('feed');
  const [sort, setSort] = useState<SortMode>('hot');
  const [tag, setTag] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchActive, setSearchActive] = useState(false);
  const [composerOpen, setComposerOpen] = useState(false);
  const [replyTarget, setReplyTarget] = useState<CommentNode | null>(null);

  // Feed: open post for thread view
  const [openPost, setOpenPost] = useState<FeedItem | null>(null);
  const [pinnedHistoryExpanded, setPinnedHistoryExpanded] = useState(false);
  // Profile: open from tapped author
  const [openProfile, setOpenProfile] = useState<Profile | null>(null);

  // Messages: open DM conversation
  const [openPeer, setOpenPeer] = useState<string | null>(null);

  // Channels: open channel or show create form
  const [openChannelId, setOpenChannelId] = useState<string | null>(null);
  const [showCreateChannel, setShowCreateChannel] = useState(false);

  const tags = feedTags(feed.items);
  const searched = searchActive ? searchFeed(feed.items, searchQuery) : feed.items;
  const arranged = arrangeFeed(searched, {tag, sort});
  const openConversation = inbox.find(c => c.peer === openPeer) ?? null;
  const openChannel = channels.find(c => c.id === openChannelId) ?? null;
  const channelMsgs = openChannelId ? onGetChannelMessages(openChannelId) : [];
  const threadNodes: CommentNode[] = openPost ? onGetThread(openPost.id) : [];
  const pinnedHistory = openPost && onGetPinnedHistory
    ? onGetPinnedHistory(openPost.id, openPost.authorPubkey)
    : null;
  const guide = onGetGuide?.() ?? null;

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
        <TabButton label="Profile" active={tab === 'profile'} onPress={() => setTab('profile')} />
        <TabButton label="Log" active={tab === 'log'} onPress={() => setTab('log')} />
      </View>

      {/* ── Composer modal ── */}
      <ComposerScreen
        visible={composerOpen}
        onClose={() => setComposerOpen(false)}
        onSubmit={onSubmit}
      />

      {/* ── Feed tab ── */}
      {tab === 'feed' && !openPost && (
        <View style={styles.flex}>
          {/* Feed action bar: Write button + Search */}
          {searchActive ? (
            <View style={styles.searchBar}>
              <TextInput
                style={styles.searchInput}
                placeholder="Search posts…"
                placeholderTextColor={colors.textMuted}
                value={searchQuery}
                onChangeText={setSearchQuery}
                autoFocus
                returnKeyType="search"
              />
              <Pressable
                style={styles.searchCancel}
                onPress={() => {
                  setSearchActive(false);
                  setSearchQuery('');
                }}>
                <Text style={styles.searchCancelText}>Cancel</Text>
              </Pressable>
            </View>
          ) : (
            <View style={styles.feedActionBar}>
              <Pressable style={styles.writeBtn} onPress={() => setComposerOpen(true)}>
                <Text style={styles.writeBtnText}>✏️  Write a post…</Text>
              </Pressable>
              <Pressable style={styles.searchBtn} onPress={() => setSearchActive(true)}>
                <Text style={styles.searchBtnText}>🔍</Text>
              </Pressable>
            </View>
          )}
          <SortTabs sort={sort} onSort={setSort} />
          <TagBar tags={tags} selected={tag} onSelect={setTag} />
          <FeedList
            items={arranged}
            sendStatus={sendStatus}
            onVote={onVote}
            onItemPress={setOpenPost}
            onRetry={onRetry}
            onAuthorPress={onGetProfile ? pubkey => {
              const p = onGetProfile(pubkey);
              setOpenProfile(p);
            } : undefined}
          />
        </View>
      )}
      {tab === 'feed' && openPost && (
        <View style={styles.flex}>
          <View style={styles.threadHeader}>
            <Pressable style={styles.backBtn} onPress={() => { setOpenPost(null); setReplyTarget(null); }}>
              <Text style={styles.backText}>← Back</Text>
            </Pressable>
            <Text style={styles.threadTitle} numberOfLines={1}>
              {openPost.title ?? openPost.content}
            </Text>
          </View>
          {/* Pinned comment — shown to everyone; only the author can add/edit via composer below */}
          {pinnedHistory?.latest && (
            <View style={styles.pinnedBanner}>
              <Text style={styles.pinnedBannerLabel}>📌 Author's note</Text>
              <Text style={styles.pinnedBannerText}>{pinnedHistory.latest.content}</Text>
              {pinnedHistory.history.length > 0 && (
                <Pressable onPress={() => setPinnedHistoryExpanded(e => !e)}>
                  <Text style={styles.pinnedHistoryToggle}>
                    {pinnedHistoryExpanded ? 'Hide edit history ▲' : `View edit history (${pinnedHistory.history.length}) ▼`}
                  </Text>
                </Pressable>
              )}
              {pinnedHistoryExpanded && pinnedHistory.history.map(ev => (
                <View key={ev.id} style={styles.pinnedHistoryItem}>
                  <Text style={styles.pinnedHistoryTs}>
                    {new Date(ev.created_at * 1000).toLocaleString()}
                  </Text>
                  <Text style={styles.pinnedHistoryText}>{ev.content}</Text>
                </View>
              ))}
            </View>
          )}
          <ThreadView
            nodes={threadNodes}
            onReply={node => setReplyTarget(node)}
          />
          {onComment && (
            <CommentComposer
              placeholder={replyTarget ? `Reply to comment…` : 'Add a comment…'}
              onSubmit={text => {
                const parent = replyTarget
                  ? {id: replyTarget.event.id, pubkey: replyTarget.event.pubkey, kind: replyTarget.event.kind}
                  : {id: openPost.id, pubkey: openPost.authorPubkey, kind: openPost.kind};
                onComment(text, openPost.id, openPost.authorPubkey, openPost.kind, parent.id, parent.pubkey, parent.kind);
                setReplyTarget(null);
              }}
            />
          )}
          {/* Pinned comment — only the post author can add/edit */}
          {currentUserPubkey === openPost.authorPubkey && onSetPinnedComment && (
            <View style={styles.pinnedComposer}>
              <Text style={styles.pinnedLabel}>📌 Pinned note</Text>
              <CommentComposer
                placeholder="Add a pinned note for this post…"
                onSubmit={text => onSetPinnedComment(openPost.id, openPost.authorPubkey, openPost.kind, text)}
              />
            </View>
          )}
        </View>
      )}

      {/* ── Channels tab ── */}
      {tab === 'channels' && !openChannelId && !showCreateChannel && (
        <View style={styles.flex}>
          <View style={styles.channelHeader}>
            <Text style={styles.channelHeading}>Channels</Text>
            <Pressable style={styles.newChannelBtn} onPress={() => setShowCreateChannel(true)}>
              <Text style={styles.newChannelText}>+ Create</Text>
            </Pressable>
          </View>
          <ChannelList
            channels={channels}
            currentUserPubkey={currentUserPubkey}
            onOpen={setOpenChannelId}
          />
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
            isOwner={openChannel.owner === currentUserPubkey}
            onBroadcast={text => onPostToChannel(openChannelId, text)}
          />
        </View>
      )}

      {/* ── Messages tab ── */}
      {tab === 'messages' &&
        (openConversation ? (
          <ConversationView
            conversation={openConversation}
            selfPubkey={currentUserPubkey ?? ''}
            onSend={text => onSendDm(openConversation.peer, text)}
            onBack={() => setOpenPeer(null)}
          />
        ) : (
          <InboxList conversations={inbox} onOpen={setOpenPeer} />
        ))}

      {/* ── Profile overlay ── */}
      {openProfile && (
        <View style={[styles.flex, styles.profileOverlay]}>
          <Pressable style={styles.backBtn} onPress={() => setOpenProfile(null)}>
            <Text style={styles.backText}>← Back</Text>
          </Pressable>
          <ProfileScreen
            profile={openProfile}
            onOpenChannel={id => {
              setOpenProfile(null);
              setTab('channels');
              setOpenChannelId(id);
            }}
          />
        </View>
      )}

      {/* ── Profile tab ── */}
      {tab === 'profile' && (
        currentUserPubkey && onGetProfile ? (
          <ProfileScreen
            profile={onGetProfile(currentUserPubkey)}
            onOpenChannel={id => {
              setTab('channels');
              setOpenChannelId(id);
            }}
          />
        ) : (
          <View style={styles.empty}>
            <Text style={styles.emptyText}>Profile not available.</Text>
          </View>
        )
      )}

      {/* ── Moderation / guide log tab ── */}
      {tab === 'log' && (
        <GuideAndLog
          log={feed.log}
          isModerator={isModerator}
          guideText={guide?.content}
          guideTitle={guide?.title}
        />
      )}
    </SafeAreaView>
  );
}

function ChannelList({
  channels,
  currentUserPubkey,
  onOpen,
}: {
  channels: Channel[];
  currentUserPubkey: string | null;
  onOpen: (id: string) => void;
}): React.JSX.Element {
  const mine = channels.filter(c => c.owner === currentUserPubkey);
  const community = channels.filter(c => c.owner !== currentUserPubkey);

  if (channels.length === 0) {
    return (
      <View style={styles.empty}>
        <Text style={styles.emptyText}>No channels yet. Create one.</Text>
      </View>
    );
  }

  return (
    <FlatList
      data={[
        ...(mine.length > 0 ? [{_header: 'MY CHANNELS'} as const] : []),
        ...mine,
        ...(community.length > 0 ? [{_header: 'COMMUNITY CHANNELS'} as const] : []),
        ...community,
      ]}
      keyExtractor={item => ('_header' in item ? item._header : item.id)}
      renderItem={({item}) => {
        if ('_header' in item) {
          return <Text style={styles.channelSection}>{item._header}</Text>;
        }
        const isOwner = item.owner === currentUserPubkey;
        return (
          <Pressable style={styles.channelRow} onPress={() => onOpen(item.id)}>
            <View style={styles.channelRowInner}>
              <Text style={styles.channelName}>{item.name}</Text>
              {isOwner && <View style={styles.ownerBadge}><Text style={styles.ownerBadgeText}>Owner</Text></View>}
            </View>
            {item.about ? <Text style={styles.channelAbout}>{item.about}</Text> : null}
          </Pressable>
        );
      }}
    />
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
  root: {flex: 1, backgroundColor: colors.bg},
  header: {paddingHorizontal: space.md, paddingVertical: space.sm, flexDirection: 'row', alignItems: 'center'},
  logo: {height: 32, width: 53},
  flex: {flex: 1},
  banner: {paddingVertical: 4, alignItems: 'center'},
  bannerOn: {backgroundColor: colors.successBg},
  bannerOff: {backgroundColor: colors.dangerBg},
  bannerText: {fontSize: typeScale.micro + 1, color: '#cfcfcf'},
  tabs: {flexDirection: 'row', borderBottomColor: colors.border, borderBottomWidth: 1},
  tab: {flex: 1, paddingVertical: 10, alignItems: 'center'},
  tabActive: {borderBottomColor: colors.accent, borderBottomWidth: 2},
  tabText: {color: colors.textSecondary, fontSize: typeScale.caption},
  tabTextActive: {color: colors.textPrimary, fontWeight: weight.semibold},

  // Feed action bar
  feedActionBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    gap: space.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  writeBtn: {
    flex: 1,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderWidth: 1,
    borderColor: colors.borderLight,
  },
  writeBtnText: {color: colors.textMuted, fontSize: typeScale.body},
  searchBtn: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderWidth: 1,
    borderColor: colors.borderLight,
  },
  searchBtnText: {fontSize: typeScale.body},
  searchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    gap: space.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  searchInput: {
    flex: 1,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    color: colors.textPrimary,
    fontSize: typeScale.body,
    borderWidth: 1,
    borderColor: colors.borderLight,
  },
  searchCancel: {paddingHorizontal: space.sm},
  searchCancelText: {color: colors.accent, fontSize: typeScale.body},

  // Thread
  threadHeader: {padding: space.md, borderBottomColor: colors.border, borderBottomWidth: 1},
  threadTitle: {color: colors.textSecondary, fontSize: typeScale.label, marginTop: 4},
  backBtn: {paddingHorizontal: space.md, paddingTop: 10, paddingBottom: 4},
  backText: {color: colors.accent, fontSize: 14},

  // Channels
  channelHeader: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: space.md},
  channelHeading: {color: colors.textPrimary, fontSize: typeScale.subheading, fontWeight: weight.bold},
  newChannelBtn: {backgroundColor: colors.tagBg, borderRadius: radius.sm, paddingHorizontal: space.md, paddingVertical: 6},
  newChannelText: {color: colors.accent, fontSize: typeScale.label, fontWeight: weight.semibold},
  channelSection: {
    fontSize: typeScale.micro,
    color: colors.textMuted,
    fontWeight: weight.semibold,
    letterSpacing: 0.8,
    paddingHorizontal: space.md,
    paddingTop: space.lg,
    paddingBottom: space.xs,
  },
  channelRow: {padding: space.md, borderBottomColor: colors.border, borderBottomWidth: 1},
  channelRowInner: {flexDirection: 'row', alignItems: 'center', gap: space.sm},
  channelName: {color: colors.textPrimary, fontSize: typeScale.body, fontWeight: weight.semibold},
  channelAbout: {color: colors.textSecondary, fontSize: typeScale.caption, marginTop: 2},
  ownerBadge: {backgroundColor: colors.tagBg, borderRadius: radius.pill, paddingHorizontal: 6, paddingVertical: 2},
  ownerBadgeText: {fontSize: typeScale.micro, color: colors.link, fontWeight: weight.semibold},
  empty: {flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xl},
  emptyText: {color: colors.textSecondary, fontSize: 14},

  // Profile overlay
  profileOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: colors.bg,
    zIndex: 10,
  },

  // Pinned comment banner (visible to all readers)
  pinnedBanner: {
    margin: space.md,
    padding: space.md,
    backgroundColor: colors.surfaceAlt,
    borderRadius: radius.sm,
    borderLeftWidth: 3,
    borderLeftColor: colors.accent,
  },
  pinnedBannerLabel: {
    fontSize: typeScale.micro,
    color: colors.accent,
    fontWeight: weight.semibold,
    letterSpacing: 0.5,
    marginBottom: space.xs,
  },
  pinnedBannerText: {fontSize: typeScale.body, color: colors.textPrimary, lineHeight: 22},
  pinnedHistoryToggle: {
    fontSize: typeScale.caption,
    color: colors.link,
    marginTop: space.xs,
  },
  pinnedHistoryItem: {
    marginTop: space.sm,
    paddingTop: space.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  pinnedHistoryTs: {fontSize: typeScale.micro, color: colors.textMuted, marginBottom: 2},
  pinnedHistoryText: {fontSize: typeScale.label, color: colors.textSecondary},

  // Pinned comment composer (author-only)
  pinnedComposer: {
    borderTopWidth: 1,
    borderTopColor: colors.border,
    backgroundColor: colors.surfaceAlt,
  },
  pinnedLabel: {
    fontSize: typeScale.micro,
    color: colors.textMuted,
    paddingHorizontal: space.md,
    paddingTop: space.sm,
    letterSpacing: 0.5,
  },
});
