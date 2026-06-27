/**
 * MainScreen — the enrolled, unlocked app (PLAN.md §2, §3.4, §3.7).
 *
 * Tabs: Feed | Channels | Messages | Moderation Log.
 * Feed: post composer, sort/tag controls, vote on posts, tap to open thread.
 * Channels: list channels, create new channel, open channel for reading/broadcasting.
 * Messages: DM inbox and conversation view.
 */
import React, {useEffect, useRef, useState} from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';

const TAGS_STORAGE_KEY = 'stiq_selected_tags';
import {
  Alert,
  Animated,
  FlatList,
  Modal,
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {nip19} from 'nostr-tools';
import {useScrollChrome} from '../../ui/useScrollChrome';
import {JumpButton} from '../../ui/JumpButton';

function npubFor(pubkey: string): string {
  try {
    return nip19.npubEncode(pubkey);
  } catch {
    return pubkey;
  }
}
import {colors, space, radius, type as typeScale, weight} from '../../ui/theme';
import {SafeWebView} from '../../ui/SafeWebView';
import {NostrLinkPreview, decodeNostrUri, type NostrEventSummary} from '../../ui/NostrLinkPreview';
import Clipboard from '@react-native-clipboard/clipboard';
import {describeConnection, isOnline, type ConnectionState} from '../../connection';
import type {Feed, FeedItem} from '../../feed/feed';
import {arrangeFeed, feedTags, type SortMode} from '../../feed/sort';
import {FeedList} from '../../feed/components/FeedList';
import {RichText} from '../../feed/components/RichText';
import {ComposerScreen} from '../../feed/components/ComposerScreen';
import {VoiceComposer} from '../../feed/components/VoiceComposer';
import {searchFeed, TIME_RANGE_LABELS, TIME_RANGE_PRESETS, type TimeRange} from '../../feed/search';
import {ThreadView} from '../../feed/components/ThreadView';
import {CommentComposer} from '../../feed/components/CommentComposer';
import type {CommentNode} from '../../feed/thread';
import type {VoteDirection} from '../../feed/voting';
import type {Conversation} from '../../dm/conversations';
import {InboxList} from '../../dm/components/InboxList';
import {ConversationView} from '../../dm/components/ConversationView';
import type {Channel, ChannelMetadata} from '../../channels/channels';
import {ChannelView} from '../../channels/components/ChannelView';
import {ChannelDetail} from '../../channels/components/ChannelDetail';
import {CreateChannel} from '../../channels/components/CreateChannel';
import {GroupView} from '../../channels/components/GroupView';
import type {GroupSummary, GroupState} from '../../channels/groups';
import type {SendStatus} from '../../nostr/outbox';
import type {Event} from 'nostr-tools/pure';
import type {Profile} from '../../profile/profile';
import {ProfileScreen} from '../../profile/components/ProfileScreen';
import {SettingsScreen} from './SettingsScreen';
import {useTheme} from '../../ui/theme';
import {GuideAndLog} from './GuideAndLog';
import type {PinnedCommentHistory} from '../../feed/pinned';
import type {DraftStoreApi, Draft} from '../../feed/drafts';
import type {PostLabel} from '../../feed/labels';

type Tab = 'feed' | 'channels' | 'messages' | 'log';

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
  onCancelSend?: (eventId: string) => void;
  onSubmit: (content: string, tags: string[], title?: string, label?: PostLabel) => void;
  onSendDm: (peer: string, text: string) => void;
  onVote: (postId: string, authorPubkey: string, direction: VoteDirection) => void;
  onVotePoll?: (pollId: string, optionIds: string[]) => void;
  onCreatePoll?: (question: string, options: {id: string; label: string}[], type: 'singlechoice' | 'multiplechoice', endsAt?: number) => void;
  onUploadImage?: (base64: string) => Promise<import('../../nostr/imeta').ImageMeta>;
  onCreateChannel: (meta: ChannelMetadata) => void;
  onPostToChannel: (channelId: string, content: string) => void;
  /** Whether the organizer allows NIP-A0 voice messages (gates the mic button). */
  allowVoice?: boolean;
  /** Publish a recorded voice message. */
  onPostVoice?: (voice: import('../../feed/voice').VoiceMessage) => Promise<void> | void;
  /** Channel ids the user subscribes to (NIP-51). */
  subscribedChannelIds?: string[];
  onSubscribeChannel?: (channelId: string) => void;
  onUnsubscribeChannel?: (channelId: string) => void;
  onGetThread: (postId: string) => CommentNode[];
  onGetChannelMessages: (channelId: string) => Event[];
  onComment?: (content: string, rootId: string, rootPubkey: string, rootKind: number, parentId: string, parentPubkey: string, parentKind: number) => void;
  /** Owner moderation: move a comment to the mod log (publish a report). */
  onModerateComment?: (commentId: string, commentAuthorPubkey: string) => void;
  /** Owner moderation: block a commenter on the owner's content. */
  onBlockCommenter?: (pubkey: string) => void;
  onSetPinnedComment?: (postId: string, postAuthorPubkey: string, postKind: number, content: string) => void;
  onGetProfile?: (pubkey: string) => Profile;
  /** Look up a learned display name for a peer's hex pubkey. */
  onGetDisplayName?: (pubkey: string) => string | undefined;
  onGetPinnedHistory?: (postId: string, postAuthor: string) => PinnedCommentHistory;
  onGetGuide?: () => {title: string; content: string} | null;
  onGetModLog?: () => import('../../moderation/modlog').ModLogEntry[];
  /** Moderator action on a feed post (hide it, or hide its author globally). */
  onModeratePost?: (postId: string, authorPubkey: string, action: 'hide' | 'hideUser') => void;
  /** Moderator: restore a hidden post/comment, or unhide a user, from the mod log. */
  onModerationRestore?: (
    targetId: string,
    targetType: import('../../moderation/modlog').ModTargetType,
    authorPubkey?: string,
  ) => void;
  draftStore?: DraftStoreApi;
  onSetDisplayName?: (name: string) => void;
  /** Look up a single cached event for Nostr link preview cards. */
  onGetEvent?: (id: string) => {pubkey: string; content: string; name?: string} | null;
  /** Thread of kind-1111 comments under a channel broadcast message. */
  onGetChannelThread?: (messageId: string) => import('../../feed/thread').CommentNode[];
  /** Post a signed comment on a channel broadcast message. */
  onPostChannelComment?: (messageId: string, messagePubkey: string, messageKind: number, content: string) => void;
  /** Whether the PIN lock screen is currently enabled. */
  pinEnabled?: boolean;
  /** Toggle the PIN lock screen on/off. */
  onSetPinEnabled?: (enabled: boolean) => void;
  /** Verify that a PIN string matches the standard slot. */
  onVerifyPin?: (pin: string) => Promise<boolean>;
  /** Emergency wipe — destroys all local data. */
  onWipe?: () => void;
  /** Load the list of enrolled communities for the Settings community switcher. */
  onLoadCommunities?: () => Promise<{list: import('../../communities/communityStore').EnrolledCommunity[]; activeId: string | null}>;
  /** Switch the active community (triggers relay reconnect). */
  onSwitchCommunity?: (id: string) => void;
  /** Read the user's configured Blossom upload endpoint ('' = disabled). */
  onGetBlossomEndpoint?: () => string;
  /** Persist a new Blossom upload endpoint. */
  onSetBlossomEndpoint?: (url: string) => void;
  /** Active community's tag policy (organizer-defined). */
  tagPolicy?: import('../../feed/tagPolicy').TagPolicy;

  // ── NIP-29 managed groups ──
  /** Groups the user is a member of (from cached relay state). */
  groups?: GroupSummary[];
  /** Whether the relay supports NIP-29 (shows the "Managed group" create option). */
  relaySupportsNip29?: boolean;
  onCreateGroup?: (meta: ChannelMetadata, closed?: boolean, isPrivate?: boolean) => void;
  onJoinGroup?: (groupId: string) => void;
  onLeaveGroup?: (groupId: string) => void;
  onKickGroupMember?: (groupId: string, pubkey: string) => void;
  /** Admin action: add a user by pubkey, or promote an existing member (asAdmin=true). */
  onAddGroupMember?: (groupId: string, pubkey: string, asAdmin: boolean) => void;
  /** Admin action: edit a group's name/about/access (kind 9002). */
  onEditGroup?: (groupId: string, meta: import('../../channels/groups').GroupMeta) => void;
  /** Admin: approve / deny a pending join request. */
  onApproveJoin?: (groupId: string, pubkey: string) => void;
  onDenyJoin?: (groupId: string, pubkey: string) => void;
  /** Owner: delete the group / transfer ownership. */
  onDeleteGroup?: (groupId: string) => void;
  onTransferGroupOwner?: (groupId: string, pubkey: string) => void;
  onPostToGroup?: (groupId: string, content: string) => void;
  /** Post a threaded reply (kind 12) to a parent message. */
  onReplyToGroup?: (groupId: string, parentId: string, content: string) => void;
  onGetGroupState?: (groupId: string) => GroupState | null;
  onGetGroupMembers?: (groupId: string) => string[];
  onGetGroupAdmins?: (groupId: string) => string[];
  onGetGroupPending?: (groupId: string) => string[];
  onGetGroupMessages?: (groupId: string) => Event[];
  onGetGroupReplies?: (groupId: string) => Map<string, Event[]>;
  /** Open/close the group-scoped relay subscription as the group view mounts/unmounts. */
  onOpenGroup?: (groupId: string) => void;
  onCloseGroup?: (groupId: string) => void;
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
  onCancelSend,
  onSubmit,
  onUploadImage,
  onSendDm,
  onVote,
  onVotePoll,
  onCreatePoll,
  onCreateChannel,
  onPostToChannel,
  allowVoice,
  onPostVoice,
  subscribedChannelIds,
  onSubscribeChannel,
  onUnsubscribeChannel,
  onGetThread,
  onGetChannelMessages,
  onComment,
  onModerateComment,
  onBlockCommenter,
  onSetPinnedComment,
  onGetProfile,
  onGetPinnedHistory,
  onGetGuide,
  onGetModLog,
  onModeratePost,
  onModerationRestore,
  draftStore,
  onSetDisplayName,
  onGetDisplayName,
  pinEnabled,
  onSetPinEnabled,
  onVerifyPin,
  onWipe,
  onGetEvent,
  onGetChannelThread,
  onPostChannelComment,
  onLoadCommunities,
  onSwitchCommunity,
  onGetBlossomEndpoint,
  onSetBlossomEndpoint,
  tagPolicy,
  groups = [],
  relaySupportsNip29 = false,
  onCreateGroup,
  onJoinGroup,
  onLeaveGroup,
  onKickGroupMember,
  onAddGroupMember,
  onEditGroup,
  onApproveJoin,
  onDenyJoin,
  onDeleteGroup,
  onTransferGroupOwner,
  onPostToGroup,
  onReplyToGroup,
  onGetGroupState,
  onGetGroupMembers,
  onGetGroupAdmins,
  onGetGroupPending,
  onGetGroupMessages,
  onGetGroupReplies,
  onOpenGroup,
  onCloseGroup,
}: MainScreenProps): React.JSX.Element {
  const {colorMode, setColorMode} = useTheme();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [tab, setTab] = useState<Tab>('feed');
  const feedListRef = useRef<FlatList<FeedItem>>(null);
  const feedScroll = useScrollChrome();
  const [sort, setSort] = useState<SortMode>('hot');
  // Multi-select tag filter (AND). Selected tags are kept in selection order and rendered first.
  const [selectedTags, setSelectedTags] = useState<string[]>([]);

  // Persist tag selection across restarts
  useEffect(() => {
    void AsyncStorage.getItem(TAGS_STORAGE_KEY).then(stored => {
      if (stored) {
        try { setSelectedTags(JSON.parse(stored) as string[]); } catch { /* ignore */ }
      }
    });
  }, []);

  const toggleTag = (t: string): void =>
    setSelectedTags(prev => {
      const next = prev.includes(t) ? prev.filter(x => x !== t) : [...prev, t];
      void AsyncStorage.setItem(TAGS_STORAGE_KEY, JSON.stringify(next));
      return next;
    });
  const [searchQuery, setSearchQuery] = useState('');
  const [searchActive, setSearchActive] = useState(false);
  const [searchTimeLabel, setSearchTimeLabel] = useState<string | null>(null);
  // Custom date range (overrides presets when set). 'from'/'to' are unix seconds; to=now if open-ended.
  const [customRange, setCustomRange] = useState<TimeRange | null>(null);
  const [customOpen, setCustomOpen] = useState(false);
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');
  const searchTimeRange: TimeRange | null = customRange
    ? customRange
    : searchTimeLabel ? (TIME_RANGE_PRESETS[searchTimeLabel]?.() ?? null) : null;
  const [composerOpen, setComposerOpen] = useState(false);
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [resumeDraft, setResumeDraft] = useState<Draft | undefined>(undefined);
  const [draftsOpen, setDraftsOpen] = useState(false);
  const [draftList, setDraftList] = useState<Draft[]>([]);
  const [replyTarget, setReplyTarget] = useState<CommentNode | null>(null);

  const openDrafts = async (): Promise<void> => {
    if (!draftStore) return;
    setDraftList(await draftStore.all());
    setDraftsOpen(true);
  };
  const startNewPost = (): void => {
    setResumeDraft(undefined);
    setComposerOpen(true);
  };
  const resume = (d: Draft): void => {
    setDraftsOpen(false);
    setResumeDraft(d);
    setComposerOpen(true);
  };

  // Feed: open post for thread view
  const [openPost, setOpenPost] = useState<FeedItem | null>(null);
  const [pinnedHistoryExpanded, setPinnedHistoryExpanded] = useState(false);
  // Profile: open from tapped author
  const [openProfile, setOpenProfile] = useState<Profile | null>(null);

  // Messages: open DM conversation
  const [openPeer, setOpenPeer] = useState<string | null>(null);

  // Channels: open channel or show create form
  const [openChannelId, setOpenChannelId] = useState<string | null>(null);
  const [channelDetailOpen, setChannelDetailOpen] = useState(false);
  const [showCreateChannel, setShowCreateChannel] = useState(false);
  // Groups (NIP-29): open group view; subscribes to the group's scoped events while mounted.
  const [openGroupId, setOpenGroupId] = useState<string | null>(null);
  useEffect(() => {
    if (!openGroupId) return;
    onOpenGroup?.(openGroupId);
    return () => onCloseGroup?.(openGroupId);
  }, [openGroupId, onOpenGroup, onCloseGroup]);

  // Tag chips: selected → pinned community tags → rest by frequency.
  const allTags = feedTags(feed.items);
  const communityTagSet = new Set(tagPolicy?.communityTags ?? []);
  const pinCommunity = tagPolicy?.pinCommunityTags !== false;
  // Ensure community tags appear even if no post carries them yet.
  const extraCommunityTags = (tagPolicy?.communityTags ?? [])
    .filter(t => !allTags.find(tc => tc.tag === t))
    .map(t => ({tag: t, count: 0}));
  const allTagsWithCommunity = [...allTags, ...extraCommunityTags];
  const orderedTags = [
    ...selectedTags.map(t => allTagsWithCommunity.find(tc => tc.tag === t) ?? {tag: t, count: 0}),
    ...(pinCommunity
      ? allTagsWithCommunity.filter(tc => !selectedTags.includes(tc.tag) && communityTagSet.has(tc.tag))
      : []),
    ...allTagsWithCommunity.filter(tc => !selectedTags.includes(tc.tag) && (!pinCommunity || !communityTagSet.has(tc.tag))),
  ];
  const searched = searchActive ? searchFeed(feed.items, searchQuery, searchTimeRange) : feed.items;
  const arranged = arrangeFeed(searched, {tags: selectedTags, sort});
  // Existing conversation, or a synthetic empty one when starting a brand-new DM from a profile.
  const openConversation =
    openPeer != null
      ? inbox.find(c => c.peer === openPeer) ?? {
          peer: openPeer,
          peerNpub: npubFor(openPeer),
          messages: [],
          lastAt: 0,
          preview: '',
        }
      : null;
  const openDM = (pubkey: string): void => {
    setOpenProfile(null);
    setTab('messages');
    setOpenPeer(pubkey);
  };
  const openChannel = channels.find(c => c.id === openChannelId) ?? null;
  const channelMsgs = openChannelId ? onGetChannelMessages(openChannelId) : [];
  const threadNodes: CommentNode[] = openPost ? onGetThread(openPost.id) : [];
  const pinnedHistory = openPost && onGetPinnedHistory
    ? onGetPinnedHistory(openPost.id, openPost.authorPubkey)
    : null;
  const guide = onGetGuide?.() ?? null;

  // Feed chrome (compose bar + sort/tag filters) lives INSIDE the feed list as its header,
  // so it simply scrolls away with the content and sits at the top — no show/hide animation.
  const feedChrome = (
    <View style={styles.chromeWrapper}>
      <View style={styles.feedActionBar}>
        <Pressable style={styles.writeBtn} onPress={startNewPost}>
          <Text style={styles.writeBtnText}>Write a post…</Text>
        </Pressable>
        {draftStore && (
          <Pressable style={styles.draftsBtn} onPress={() => { void openDrafts(); }}>
            <Text style={styles.draftsBtnText}>Drafts</Text>
          </Pressable>
        )}
        {allowVoice && onPostVoice && (
          <Pressable
            style={styles.searchBtn}
            accessibilityLabel="record voice message"
            onPress={() => setVoiceOpen(true)}>
            <Text style={styles.searchBtnText}>🎙️</Text>
          </Pressable>
        )}
        <Pressable style={styles.searchBtn} onPress={() => setSearchActive(true)}>
          <Text style={styles.searchBtnText}>🔍</Text>
        </Pressable>
      </View>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.filterRow}
        contentContainerStyle={styles.filterContent}>
        {/* Active sort chip always renders first (left), inactive second (right) */}
        {(['hot', 'new'] as SortMode[])
          .sort((a: SortMode) => (a === sort ? -1 : 1))
          .map((mode: SortMode) => (
            <Pressable
              key={mode}
              style={[styles.sortChip, sort === mode && styles.sortChipActive]}
              onPress={() => setSort(mode)}>
              <Text style={[styles.sortChipText, sort === mode && styles.sortChipTextActive]}>
                {mode === 'hot' ? 'Rising' : 'New'}
              </Text>
            </Pressable>
          ))}
        <View style={styles.filterSep} />
        <Pressable
          style={[styles.tagChip, selectedTags.length === 0 && styles.tagChipActive]}
          onPress={() => { setSelectedTags([]); void AsyncStorage.setItem(TAGS_STORAGE_KEY, '[]'); }}>
          <Text style={[styles.tagChipText, selectedTags.length === 0 && styles.tagChipTextActive]}>All</Text>
        </Pressable>
        {orderedTags.map(({tag: t, count}) => {
          const active = selectedTags.includes(t);
          return (
            <Pressable
              key={t}
              style={[styles.tagChip, active && styles.tagChipActive]}
              onPress={() => toggleTag(t)}>
              <Text style={[styles.tagChipText, active && styles.tagChipTextActive]}>
                {active ? '✓ ' : ''}#{t} {count}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );

  return (
    <SafeAreaView style={styles.root} onTouchStart={onUserActivity}>
      <View style={styles.header}>
        <Pressable onPress={() => setSettingsOpen(true)} hitSlop={8}>
          <Text style={styles.stiqTitle}>Stiq.</Text>
        </Pressable>
      </View>
      <SettingsScreen
        visible={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        profile={currentUserPubkey && onGetProfile ? onGetProfile(currentUserPubkey) : undefined}
        onOpenProfile={() => {
          if (currentUserPubkey && onGetProfile) {
            setOpenProfile(onGetProfile(currentUserPubkey));
          }
        }}
        onOpenDrafts={() => { void openDrafts(); }}
        colorMode={colorMode}
        onSetColorMode={setColorMode}
        pinEnabled={pinEnabled}
        onSetPinEnabled={onSetPinEnabled}
        onVerifyPin={onVerifyPin}
        onWipe={onWipe}
        onLoadCommunities={onLoadCommunities}
        onSwitchCommunity={onSwitchCommunity}
        onGetBlossomEndpoint={onGetBlossomEndpoint}
        onSetBlossomEndpoint={onSetBlossomEndpoint}
      />

      {/* Custom date-range dialog for search */}
      <Modal visible={customOpen} transparent animationType="fade" onRequestClose={() => setCustomOpen(false)}>
        <Pressable style={styles.linkDialogOverlay} onPress={() => setCustomOpen(false)}>
          <Pressable style={styles.linkDialog} onPress={() => {}}>
            <Text style={styles.linkDialogLabel}>CUSTOM DATE RANGE</Text>
            <Text style={styles.customHint}>From (YYYY-MM-DD)</Text>
            <TextInput
              style={styles.customInput}
              placeholder="2026-01-01"
              placeholderTextColor={colors.textMuted}
              value={customFrom}
              onChangeText={setCustomFrom}
              autoCapitalize="none"
              keyboardType="numbers-and-punctuation"
            />
            <Text style={styles.customHint}>To (YYYY-MM-DD, blank = now)</Text>
            <TextInput
              style={styles.customInput}
              placeholder="now"
              placeholderTextColor={colors.textMuted}
              value={customTo}
              onChangeText={setCustomTo}
              autoCapitalize="none"
              keyboardType="numbers-and-punctuation"
            />
            <View style={styles.linkDialogActions}>
              <Pressable style={styles.linkDialogCancel} onPress={() => setCustomOpen(false)}>
                <Text style={styles.linkDialogCancelText}>Cancel</Text>
              </Pressable>
              <Pressable
                style={styles.linkDialogOpen}
                onPress={() => {
                  const fromMs = Date.parse(`${customFrom}T00:00:00`);
                  if (Number.isNaN(fromMs)) return; // need a valid From
                  const toMs = customTo.trim() ? Date.parse(`${customTo}T23:59:59`) : Date.now();
                  const to = Number.isNaN(toMs) ? Math.floor(Date.now() / 1000) : Math.floor(toMs / 1000);
                  setCustomRange({from: Math.floor(fromMs / 1000), to});
                  setSearchTimeLabel(null);
                  setCustomOpen(false);
                }}>
                <Text style={styles.linkDialogOpenText}>Apply</Text>
              </Pressable>
            </View>
          </Pressable>
        </Pressable>
      </Modal>

      <View style={[styles.banner, isOnline(connection) ? styles.bannerOn : styles.bannerOff]}>
        <Text style={styles.bannerText}>{describeConnection(connection)}</Text>
      </View>
      <View style={styles.tabs}>
        <TabButton label="Feed" active={tab === 'feed'} onPress={() => { setTab('feed'); setOpenPost(null); }} />
        <TabButton label="Channels" active={tab === 'channels'} onPress={() => { setTab('channels'); setOpenChannelId(null); setChannelDetailOpen(false); setShowCreateChannel(false); setOpenGroupId(null); }} />
        <TabButton label="Messages" active={tab === 'messages'} onPress={() => { setTab('messages'); setOpenPeer(null); }} />
        <TabButton label="Log" active={tab === 'log'} onPress={() => setTab('log')} />
      </View>

      {/* ── Composer modal ── */}
      <ComposerScreen
        visible={composerOpen}
        onClose={() => { setComposerOpen(false); setResumeDraft(undefined); }}
        onSubmit={onSubmit}
        onCreatePoll={onCreatePoll}
        onUploadImage={onUploadImage}
        draftStore={draftStore}
        initialDraft={resumeDraft}
        tagPolicy={tagPolicy}
      />

      {/* ── Voice message recorder (organizer-gated) ── */}
      {allowVoice && onPostVoice && (
        <VoiceComposer
          visible={voiceOpen}
          onClose={() => setVoiceOpen(false)}
          onSend={onPostVoice}
        />
      )}

      {/* ── Drafts list modal ── */}
      <Modal visible={draftsOpen} animationType="slide" transparent onRequestClose={() => setDraftsOpen(false)}>
        <Pressable style={styles.draftsOverlay} onPress={() => setDraftsOpen(false)}>
          <Pressable style={styles.draftsSheet}>
            <Text style={styles.draftsTitle}>Drafts</Text>
            {draftList.length === 0 ? (
              <Text style={styles.draftsEmpty}>No saved drafts.</Text>
            ) : (
              <ScrollView style={styles.draftsScroll}>
                {draftList.map(d => (
                  <Pressable key={d.id} style={styles.draftRow} onPress={() => resume(d)}>
                    <Text style={styles.draftRowTitle} numberOfLines={1}>
                      {d.title?.trim() || d.content.trim() || '(empty draft)'}
                    </Text>
                    <Text style={styles.draftRowMeta}>{new Date(d.savedAt).toLocaleString()}</Text>
                    <Pressable
                      hitSlop={8}
                      onPress={() => {
                        void draftStore?.delete(d.id);
                        setDraftList(list => list.filter(x => x.id !== d.id));
                      }}>
                      <Text style={styles.draftDelete}>Delete</Text>
                    </Pressable>
                  </Pressable>
                ))}
              </ScrollView>
            )}
            <Pressable style={styles.draftsClose} onPress={() => setDraftsOpen(false)}>
              <Text style={styles.draftsCloseText}>Close</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>

      {/* ── Feed tab ── */}
      {tab === 'feed' && !openPost && (
        <View style={styles.flex}>
          {/* Search bar — shown when active, replaces chrome */}
          {searchActive && (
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
                  setSearchTimeLabel(null);
                }}>
                <Text style={styles.searchCancelText}>Cancel</Text>
              </Pressable>
            </View>
          )}

          {/* Search filter row — always visible when search is active */}
          {searchActive && (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={styles.filterRow}
              contentContainerStyle={styles.filterContent}>
              {/* Time range presets */}
              <Pressable
                style={[styles.timeChip, searchTimeLabel === null && !customRange && styles.timeChipActive]}
                onPress={() => { setSearchTimeLabel(null); setCustomRange(null); }}>
                <Text style={[styles.timeChipText, searchTimeLabel === null && !customRange && styles.timeChipTextActive]}>All time</Text>
              </Pressable>
              {TIME_RANGE_LABELS.map(label => (
                <Pressable
                  key={label}
                  style={[styles.timeChip, !customRange && searchTimeLabel === label && styles.timeChipActive]}
                  onPress={() => { setCustomRange(null); setSearchTimeLabel(l => (l === label ? null : label)); }}>
                  <Text style={[styles.timeChipText, !customRange && searchTimeLabel === label && styles.timeChipTextActive]}>{label}</Text>
                </Pressable>
              ))}
              {/* Custom date range */}
              <Pressable
                style={[styles.timeChip, customRange !== null && styles.timeChipActive]}
                onPress={() => {
                  setCustomFrom(customRange ? new Date(customRange.from * 1000).toISOString().slice(0, 10) : '');
                  setCustomTo(customRange && customRange.to < Math.floor(Date.now() / 1000) - 60
                    ? new Date(customRange.to * 1000).toISOString().slice(0, 10) : '');
                  setCustomOpen(true);
                }}>
                <Text style={[styles.timeChipText, customRange !== null && styles.timeChipTextActive]}>
                  {customRange ? '📅 Custom ✓' : '📅 Custom'}
                </Text>
              </Pressable>
              <View style={styles.filterSep} />
              {(['hot', 'new', 'top'] as SortMode[])
                .sort((a: SortMode) => (a === sort ? -1 : 1))
                .map((mode: SortMode) => (
                  <Pressable
                    key={mode}
                    style={[styles.sortChip, sort === mode && styles.sortChipActive]}
                    onPress={() => setSort(mode)}>
                    <Text style={[styles.sortChipText, sort === mode && styles.sortChipTextActive]}>
                      {mode === 'hot' ? 'Rising' : mode === 'new' ? 'New' : 'Top'}
                    </Text>
                  </Pressable>
                ))}
              <View style={styles.filterSep} />
              <Pressable
                style={[styles.tagChip, selectedTags.length === 0 && styles.tagChipActive]}
                onPress={() => { setSelectedTags([]); void AsyncStorage.setItem(TAGS_STORAGE_KEY, '[]'); }}>
                <Text style={[styles.tagChipText, selectedTags.length === 0 && styles.tagChipTextActive]}>All</Text>
              </Pressable>
              {orderedTags.map(({tag: t, count}) => {
                const active = selectedTags.includes(t);
                return (
                  <Pressable
                    key={t}
                    style={[styles.tagChip, active && styles.tagChipActive]}
                    onPress={() => toggleTag(t)}>
                    <Text style={[styles.tagChipText, active && styles.tagChipTextActive]}>
                      {active ? '✓ ' : ''}#{t} {count}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          )}
          <FeedList
            ref={feedListRef}
            items={arranged}
            header={!searchActive ? feedChrome : null}
            sendStatus={sendStatus}
            onScroll={feedScroll.onScroll}
            onVote={onVote}
            onVotePoll={onVotePoll}
            onLookupEvent={onGetEvent}
            onOpenNostrPost={id => {
              const item = feed.items.find(f => f.id === id);
              if (item) setOpenPost(item);
            }}
            onItemPress={setOpenPost}
            onRetry={onRetry}
            onCancel={onCancelSend}
            onAuthorPress={onGetProfile ? pubkey => {
              const p = onGetProfile(pubkey);
              setOpenProfile(p);
            } : undefined}
            isModerator={isModerator}
            onModeratePost={onModeratePost}
          />
          <JumpButton
            visible={feedScroll.showJump}
            direction="up"
            onPress={() => feedListRef.current?.scrollToOffset({offset: 0, animated: true})}
          />
        </View>
      )}
      {tab === 'feed' && openPost && (
        <View style={styles.flex}>
          <View style={styles.threadHeader}>
            <Pressable style={styles.backBtn} onPress={() => { setOpenPost(null); setReplyTarget(null); }}>
              <Text style={styles.backText}>← Back</Text>
            </Pressable>
          </View>
          <ThreadView
            nodes={threadNodes}
            onReply={node => setReplyTarget(node)}
            getAuthorName={ev => onGetProfile?.(ev.pubkey)?.name ?? null}
            canModerate={!!currentUserPubkey && currentUserPubkey === openPost.authorPubkey}
            onModerate={ev => {
              Alert.alert('Move to mod log?', 'This comment will be hidden from everyone on this post.', [
                {text: 'Cancel', style: 'cancel'},
                {text: 'Hide', style: 'destructive', onPress: () => onModerateComment?.(ev.id, ev.pubkey)},
              ]);
            }}
            onBlock={ev => {
              Alert.alert('Block this user?', 'Their comments on your posts will be hidden from everyone.', [
                {text: 'Cancel', style: 'cancel'},
                {text: 'Block', style: 'destructive', onPress: () => onBlockCommenter?.(ev.pubkey)},
              ]);
            }}
            isModerator={isModerator}
            onModeratorHide={ev => {
              Alert.alert('Hide this comment?', 'It will be hidden community-wide and logged in the mod log.', [
                {text: 'Cancel', style: 'cancel'},
                {text: 'Hide', style: 'destructive', onPress: () => onModeratePost?.(ev.id, ev.pubkey, 'hide')},
              ]);
            }}
            onModeratorHideUser={ev => {
              Alert.alert('Hide this user?', 'All of their content will be hidden community-wide.', [
                {text: 'Cancel', style: 'cancel'},
                {text: 'Hide user', style: 'destructive', onPress: () => onModeratePost?.(ev.id, ev.pubkey, 'hideUser')},
              ]);
            }}
            listHeader={
              <View>
                {/* Post body — prominent */}
                <View style={styles.postBody}>
                  {/* Author — display name when known, else shortened npub. Tap to open profile. */}
                  <Pressable
                    onPress={() => {
                      if (onGetProfile) setOpenProfile(onGetProfile(openPost.authorPubkey));
                    }}
                    hitSlop={6}>
                    <Text style={styles.postBodyAuthor}>
                      {onGetProfile?.(openPost.authorPubkey)?.name?.trim() ||
                        `${openPost.author.slice(0, 12)}…${openPost.author.slice(-4)}`}
                    </Text>
                  </Pressable>
                  {openPost.title ? (
                    <Text style={styles.postBodyTitle}>{openPost.title}</Text>
                  ) : null}
                  <BodyWithLinks
                    content={openPost.content}
                    onLookupEvent={onGetEvent}
                    onOpenNostrPost={id => {
                      const item = feed.items.find(f => f.id === id);
                      if (item) setOpenPost(item);
                    }}
                  />
                  <Text style={styles.postBodyMeta}>
                    {new Date(openPost.createdAt * 1000).toLocaleDateString(undefined, {year: 'numeric', month: 'short', day: 'numeric'})}
                  </Text>
                </View>
                {/* Pinned note — shown to everyone */}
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
                        <Text style={styles.pinnedHistoryTs}>{new Date(ev.created_at * 1000).toLocaleString()}</Text>
                        <Text style={styles.pinnedHistoryText}>{ev.content}</Text>
                      </View>
                    ))}
                  </View>
                )}
                {/* Comments section label */}
                <View style={styles.commentsDivider}>
                  <Text style={styles.commentsDividerText}>Comments</Text>
                </View>
              </View>
            }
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
      {tab === 'channels' && !openChannelId && !openGroupId && !showCreateChannel && (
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
            subscribedIds={subscribedChannelIds}
            onSubscribe={onSubscribeChannel}
            onUnsubscribe={onUnsubscribeChannel}
            onOpen={id => { setChannelDetailOpen(false); setOpenChannelId(id); }}
          />
          {groups.length > 0 && (
            <View>
              <Text style={[styles.channelHeading, styles.groupsHeading]}>Managed groups</Text>
              {groups.map(g => (
                <Pressable
                  key={g.id}
                  style={styles.groupRow}
                  onPress={() => setOpenGroupId(g.id)}
                  accessibilityLabel={`open-group-${g.id}`}>
                  <View style={styles.groupBadge}><Text style={styles.groupBadgeText}>NIP-29</Text></View>
                  <View style={{flex: 1}}>
                    <Text style={styles.groupName} numberOfLines={1}>{g.name}</Text>
                    <Text style={styles.groupMeta}>
                      {g.memberCount} member{g.memberCount === 1 ? '' : 's'}{g.isAdmin ? ' · admin' : ''}
                    </Text>
                  </View>
                  <Text style={styles.groupChevron}>›</Text>
                </Pressable>
              ))}
            </View>
          )}
        </View>
      )}
      {tab === 'channels' && openGroupId && (
        <GroupView
          groupId={openGroupId}
          name={onGetGroupState?.(openGroupId)?.name ?? groups.find(g => g.id === openGroupId)?.name ?? 'group'}
          about={onGetGroupState?.(openGroupId)?.about}
          closed={onGetGroupState?.(openGroupId)?.closed}
          isPrivate={onGetGroupState?.(openGroupId)?.private}
          members={onGetGroupMembers?.(openGroupId) ?? []}
          admins={onGetGroupAdmins?.(openGroupId) ?? []}
          pending={onGetGroupPending?.(openGroupId) ?? []}
          messages={onGetGroupMessages?.(openGroupId) ?? []}
          repliesByParent={onGetGroupReplies?.(openGroupId)}
          currentUserPubkey={currentUserPubkey ?? undefined}
          isMember={!!currentUserPubkey && (onGetGroupMembers?.(openGroupId) ?? []).includes(currentUserPubkey)}
          isAdmin={!!currentUserPubkey && (onGetGroupAdmins?.(openGroupId) ?? []).includes(currentUserPubkey)}
          isOwner={!!currentUserPubkey && onGetGroupState?.(openGroupId)?.owner === currentUserPubkey}
          onJoin={() => onJoinGroup?.(openGroupId)}
          onLeave={() => { onLeaveGroup?.(openGroupId); setOpenGroupId(null); }}
          onKick={pubkey => onKickGroupMember?.(openGroupId, pubkey)}
          onAddMember={onAddGroupMember ? (pk, asAdmin) => onAddGroupMember(openGroupId, pk, asAdmin) : undefined}
          onEditGroup={onEditGroup ? meta => onEditGroup(openGroupId, meta) : undefined}
          onApprove={onApproveJoin ? pk => onApproveJoin(openGroupId, pk) : undefined}
          onDeny={onDenyJoin ? pk => onDenyJoin(openGroupId, pk) : undefined}
          onDelete={onDeleteGroup ? () => { onDeleteGroup(openGroupId); setOpenGroupId(null); } : undefined}
          onTransfer={onTransferGroupOwner ? pk => onTransferGroupOwner(openGroupId, pk) : undefined}
          onPostChat={text => onPostToGroup?.(openGroupId, text)}
          onReply={onReplyToGroup ? (parentId, text) => onReplyToGroup(openGroupId, parentId, text) : undefined}
          onBack={() => setOpenGroupId(null)}
        />
      )}
      {tab === 'channels' && showCreateChannel && (
        <View style={styles.flex}>
          <Pressable style={styles.backBtn} onPress={() => setShowCreateChannel(false)}>
            <Text style={styles.backText}>← Cancel</Text>
          </Pressable>
          <CreateChannel
            managedAvailable={relaySupportsNip29 && !!onCreateGroup}
            onCreate={(meta, kind, closed, isPrivate) => {
              if (kind === 'group' && onCreateGroup) {
                onCreateGroup(meta, closed, isPrivate);
              } else {
                onCreateChannel(meta);
              }
              setShowCreateChannel(false);
            }}
          />
        </View>
      )}
      {tab === 'channels' && openChannelId && openChannel && !channelDetailOpen && (
        <View style={styles.flex}>
          <Pressable style={styles.backBtn} onPress={() => setOpenChannelId(null)}>
            <Text style={styles.backText}>← Channels</Text>
          </Pressable>
          <ChannelView
            channel={openChannel}
            messages={channelMsgs}
            isOwner={openChannel.owner === currentUserPubkey}
            currentUserPubkey={currentUserPubkey ?? undefined}
            subscribed={subscribedChannelIds?.includes(openChannelId)}
            onSubscribe={onSubscribeChannel ? () => onSubscribeChannel(openChannelId) : undefined}
            onUnsubscribe={onUnsubscribeChannel ? () => onUnsubscribeChannel(openChannelId) : undefined}
            onBroadcast={text => onPostToChannel(openChannelId, text)}
            onOpenDetail={() => setChannelDetailOpen(true)}
            sendStatus={sendStatus}
            onRetry={onRetry}
            onCancel={onCancelSend}
            onGetEvent={onGetEvent}
            onGetChannelThread={onGetChannelThread}
            onPostChannelComment={onPostChannelComment}
            isModerator={isModerator}
            onModerate={onModeratePost}
          />
        </View>
      )}
      {tab === 'channels' && openChannelId && openChannel && channelDetailOpen && (
        <View style={styles.flex}>
          <Pressable style={styles.backBtn} onPress={() => setChannelDetailOpen(false)}>
            <Text style={styles.backText}>← {openChannel.name}</Text>
          </Pressable>
          <ChannelDetail
            channel={openChannel}
            onOpenOwner={onGetProfile ? pubkey => {
              setChannelDetailOpen(false);
              setOpenProfile(onGetProfile(pubkey));
            } : undefined}
          />
        </View>
      )}

      {/* ── Messages tab ── */}
      {tab === 'messages' &&
        (openConversation ? (
          <ConversationView
            conversation={openConversation}
            selfPubkey={currentUserPubkey ?? ''}
            peerDisplayName={onGetDisplayName ? onGetDisplayName(openConversation.peer) : undefined}
            onSend={text => onSendDm(openConversation.peer, text)}
            onBack={() => setOpenPeer(null)}
            onGetEvent={onGetEvent}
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
            editable={openProfile.pubkey === currentUserPubkey}
            onSaveName={openProfile.pubkey === currentUserPubkey ? onSetDisplayName : undefined}
            onOpenDM={openProfile.pubkey !== currentUserPubkey ? openDM : undefined}
            onOpenChannel={id => {
              setOpenProfile(null);
              setTab('channels');
              setOpenChannelId(id);
            }}
            onOpenPost={item => {
              setOpenProfile(null);
              setOpenPost(item);
              setTab('feed');
            }}
          />
        </View>
      )}

      {/* ── Moderation / guide log tab ── */}
      {tab === 'log' && (
        <GuideAndLog
          log={feed.log}
          isModerator={isModerator}
          guideText={guide?.content}
          guideTitle={guide?.title}
          entries={onGetModLog?.()}
          onRestore={onModerationRestore}
        />
      )}
    </SafeAreaView>
  );
}

// ── Link bubble helpers ────────────────────────────────────────────────────

const CONTENT_RE = /nostr:(?:nevent1|note1)[a-z0-9]+|https?:\/\/[^\s]+/g;

type ContentPart =
  | {type: 'text'; value: string}
  | {type: 'link'; url: string}
  | {type: 'nostr'; uri: string};

function splitContent(text: string): ContentPart[] {
  const parts: ContentPart[] = [];
  let last = 0;
  for (const match of text.matchAll(CONTENT_RE)) {
    if (match.index! > last) {
      parts.push({type: 'text', value: text.slice(last, match.index)});
    }
    const m = match[0];
    if (m.startsWith('nostr:')) {
      parts.push({type: 'nostr', uri: m});
    } else {
      parts.push({type: 'link', url: m});
    }
    last = match.index! + m.length;
  }
  if (last < text.length) {
    parts.push({type: 'text', value: text.slice(last)});
  }
  return parts;
}

function BodyWithLinks({
  content,
  onLookupEvent,
  onOpenNostrPost,
}: {
  content: string;
  onLookupEvent?: (id: string) => NostrEventSummary | null;
  onOpenNostrPost?: (id: string) => void;
}): React.JSX.Element {
  // RichText renders text + http links inline (with its own Copy/Open dialog).
  // Only nostr: URIs are pulled out into block preview cards below the body.
  const parts = splitContent(content);
  const nostrLinks = parts.filter(p => p.type === 'nostr');
  const textBody = parts
    .map(p => (p.type === 'nostr' ? '' : p.type === 'link' ? p.url : p.value))
    .join('');

  return (
    <View>
      <RichText style={styles.postBodyContent} content={textBody} />
      {nostrLinks.map((p, i) =>
        p.type === 'nostr' ? (
          <NostrLinkPreview
            key={i}
            uri={p.uri}
            onLookup={id => onLookupEvent ? onLookupEvent(id) : null}
            onOpen={onOpenNostrPost}
          />
        ) : null
      )}
    </View>
  );
}

function ChannelList({
  channels,
  currentUserPubkey,
  subscribedIds,
  onSubscribe,
  onUnsubscribe,
  onOpen,
}: {
  channels: Channel[];
  currentUserPubkey: string | null;
  subscribedIds?: string[];
  onSubscribe?: (id: string) => void;
  onUnsubscribe?: (id: string) => void;
  onOpen: (id: string) => void;
}): React.JSX.Element {
  const subs = new Set(subscribedIds ?? []);
  const mine = channels.filter(c => c.owner === currentUserPubkey);
  const subscribed = channels.filter(c => c.owner !== currentUserPubkey && subs.has(c.id));
  const discover = channels.filter(c => c.owner !== currentUserPubkey && !subs.has(c.id));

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
        ...(subscribed.length > 0 ? [{_header: 'SUBSCRIBED'} as const] : []),
        ...subscribed,
        ...(discover.length > 0 ? [{_header: 'DISCOVER'} as const] : []),
        ...discover,
      ]}
      keyExtractor={item => ('_header' in item ? item._header : item.id)}
      renderItem={({item}) => {
        if ('_header' in item) {
          return <Text style={styles.channelSection}>{item._header}</Text>;
        }
        const isOwner = item.owner === currentUserPubkey;
        const isSubscribed = subs.has(item.id);
        return (
          <Pressable style={styles.channelRow} onPress={() => onOpen(item.id)}>
            <View style={styles.channelRowInner}>
              <Text style={styles.channelName}>{item.name}</Text>
              {isOwner ? (
                <View style={styles.ownerBadge}><Text style={styles.ownerBadgeText}>Owner</Text></View>
              ) : (onSubscribe || onUnsubscribe) ? (
                <Pressable
                  style={[styles.subBtn, isSubscribed && styles.subBtnActive]}
                  hitSlop={6}
                  onPress={() => (isSubscribed ? onUnsubscribe?.(item.id) : onSubscribe?.(item.id))}>
                  <Text style={[styles.subBtnText, isSubscribed && styles.subBtnTextActive]}>
                    {isSubscribed ? '✓ Subscribed' : '+ Subscribe'}
                  </Text>
                </Pressable>
              ) : null}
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
  stiqTitle: {
    fontFamily: 'serif',
    fontSize: 22,
    fontWeight: weight.bold,
    color: colors.textPrimary,
    letterSpacing: 0.5,
  },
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

  // Animated chrome wrapper
  chromeWrapper: {overflow: 'hidden'},

  // Feed action bar
  feedActionBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.md,
    paddingVertical: space.xs,
    gap: space.xs,
  },
  writeBtn: {
    flex: 1,
    backgroundColor: colors.accent,
    borderRadius: radius.pill,
    paddingHorizontal: space.md,
    paddingVertical: 7,
    alignItems: 'center',
    justifyContent: 'center',
  },
  writeBtnText: {color: colors.onAccent, fontSize: typeScale.label, fontWeight: weight.semibold},
  searchBtn: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    paddingHorizontal: space.sm,
    paddingVertical: 7,
    borderWidth: 1,
    borderColor: colors.borderLight,
  },
  searchBtnText: {fontSize: typeScale.label},
  draftsBtn: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    paddingHorizontal: space.sm,
    paddingVertical: 7,
    borderWidth: 1,
    borderColor: colors.borderLight,
  },
  draftsBtnText: {fontSize: typeScale.caption, color: colors.textSecondary, fontWeight: weight.semibold},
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

  // Thread / post page
  threadHeader: {borderBottomColor: colors.border, borderBottomWidth: 1},
  backBtn: {paddingHorizontal: space.md, paddingTop: 10, paddingBottom: 8},
  backText: {color: colors.accent, fontSize: 14},
  postBody: {
    padding: space.lg,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  postBodyAuthor: {
    fontSize: typeScale.label,
    fontWeight: weight.semibold,
    color: colors.accent,
    marginBottom: space.sm,
  },
  postBodyTitle: {
    fontSize: typeScale.heading,
    fontWeight: weight.bold,
    color: colors.textPrimary,
    marginBottom: space.md,
    lineHeight: 30,
  },
  postBodyContent: {
    fontSize: typeScale.body + 1,
    color: colors.textPrimary,
    lineHeight: 26,
    marginBottom: space.md,
  },
  postBodyMeta: {
    fontSize: typeScale.caption,
    color: colors.textMuted,
  },
  commentsDivider: {
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    backgroundColor: colors.surfaceAlt,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  commentsDividerText: {
    fontSize: typeScale.micro,
    color: colors.textMuted,
    fontWeight: weight.semibold,
    letterSpacing: 0.8,
    textTransform: 'uppercase',
  },

  // Filter row (sort + tags merged)
  filterRow: {flexGrow: 0, flexShrink: 0, borderBottomWidth: 1, borderBottomColor: colors.border},
  filterContent: {paddingHorizontal: space.md, paddingVertical: space.sm, gap: space.xs, alignItems: 'center'},
  sortChip: {
    paddingVertical: 5,
    paddingHorizontal: space.md,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    marginRight: 4,
  },
  sortChipActive: {backgroundColor: colors.accent},
  sortChipText: {color: colors.textSecondary, fontSize: 13, fontWeight: weight.semibold},
  sortChipTextActive: {color: colors.onAccent},
  filterSep: {width: 1, height: 20, backgroundColor: colors.border, marginHorizontal: 4},
  timeChip: {
    paddingVertical: 5,
    paddingHorizontal: space.md,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    marginRight: 4,
    borderWidth: 1,
    borderColor: colors.borderLight,
  },
  timeChipActive: {backgroundColor: colors.warning, borderColor: colors.warning},
  timeChipText: {color: colors.textSecondary, fontSize: 12, fontWeight: weight.semibold},
  timeChipTextActive: {color: '#1a1a00'},
  tagChip: {
    paddingVertical: 5,
    paddingHorizontal: space.md,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    marginRight: 4,
  },
  tagChipActive: {backgroundColor: colors.accent},
  tagChipText: {color: colors.textSecondary, fontSize: 13},
  tagChipTextActive: {color: colors.onAccent},

  // Channels
  channelHeader: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: space.md},
  channelHeading: {color: colors.textPrimary, fontSize: typeScale.subheading, fontWeight: weight.bold},
  newChannelBtn: {backgroundColor: colors.tagBg, borderRadius: radius.sm, paddingHorizontal: space.md, paddingVertical: 6},
  newChannelText: {color: colors.accent, fontSize: typeScale.label, fontWeight: weight.semibold},
  groupsHeading: {marginTop: space.md, marginHorizontal: space.md, marginBottom: space.xs},
  groupRow: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm,
    marginHorizontal: space.md, marginVertical: 3, padding: space.md,
    backgroundColor: colors.surface, borderRadius: radius.md,
  },
  groupBadge: {
    backgroundColor: colors.tagBg, borderRadius: radius.sm,
    paddingHorizontal: 6, paddingVertical: 2,
  },
  groupBadgeText: {color: colors.accent, fontSize: typeScale.micro, fontWeight: weight.bold},
  groupName: {color: colors.textPrimary, fontSize: typeScale.body, fontWeight: weight.semibold},
  groupMeta: {color: colors.textSecondary, fontSize: typeScale.caption, marginTop: 2},
  groupChevron: {color: colors.textMuted, fontSize: typeScale.subheading},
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
  subBtn: {borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: 4, borderWidth: 1, borderColor: colors.accent},
  subBtnActive: {backgroundColor: colors.accent, borderColor: colors.accent},
  subBtnText: {fontSize: typeScale.micro, color: colors.accent, fontWeight: weight.semibold},
  subBtnTextActive: {color: colors.onAccent},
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

  // Drafts sheet
  draftsOverlay: {flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'flex-end'},
  draftsSheet: {backgroundColor: colors.surface, borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg, padding: space.lg, maxHeight: '70%'},
  draftsTitle: {fontSize: typeScale.subheading, fontWeight: weight.bold, color: colors.textPrimary, marginBottom: space.md},
  draftsEmpty: {fontSize: typeScale.body, color: colors.textMuted, paddingVertical: space.lg, textAlign: 'center'},
  draftsScroll: {flexGrow: 0},
  draftRow: {paddingVertical: space.md, borderBottomWidth: 1, borderBottomColor: colors.border},
  draftRowTitle: {fontSize: typeScale.body, color: colors.textPrimary, fontWeight: weight.semibold},
  draftRowMeta: {fontSize: typeScale.caption, color: colors.textMuted, marginTop: 2},
  draftDelete: {fontSize: typeScale.caption, color: colors.danger, marginTop: 4},
  draftsClose: {marginTop: space.md, alignItems: 'center', paddingVertical: space.sm},
  draftsCloseText: {fontSize: typeScale.body, color: colors.accent, fontWeight: weight.semibold},

  // Link bubbles
  linkBubbleRow: {flexDirection: 'row', flexWrap: 'wrap', gap: space.xs, marginTop: space.sm},
  linkBubble: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surfaceAlt,
    borderRadius: radius.md,
    paddingHorizontal: space.md,
    paddingVertical: 6,
    borderWidth: 1,
    borderColor: colors.borderLight,
  },
  linkBubbleText: {color: colors.link, fontSize: typeScale.caption, fontWeight: weight.semibold},
  linkDialogOverlay: {flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'center', alignItems: 'center'},
  linkDialog: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    padding: space.lg,
    width: '85%',
    gap: space.md,
  },
  linkDialogLabel: {fontSize: typeScale.caption, color: colors.textMuted, fontWeight: weight.semibold, letterSpacing: 0.5},
  linkDialogUrl: {fontSize: typeScale.label, color: colors.textPrimary, lineHeight: 20},
  customHint: {fontSize: typeScale.caption, color: colors.textSecondary, marginTop: space.xs},
  customInput: {
    borderWidth: 1,
    borderColor: colors.borderLight,
    borderRadius: radius.sm,
    backgroundColor: colors.surfaceAlt,
    color: colors.textPrimary,
    fontSize: typeScale.body,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
  },
  linkDialogActions: {flexDirection: 'row', justifyContent: 'flex-end', gap: space.sm, marginTop: space.sm, alignItems: 'center'},
  linkDialogCopy: {paddingHorizontal: space.md, paddingVertical: space.sm},
  linkDialogCopyText: {color: colors.link, fontSize: typeScale.body},
  linkDialogCancel: {paddingHorizontal: space.md, paddingVertical: space.sm},
  linkDialogCancelText: {color: colors.textSecondary, fontSize: typeScale.body},
  linkDialogOpen: {
    backgroundColor: colors.accent,
    borderRadius: radius.md,
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
  },
  linkDialogOpenText: {color: colors.onAccent, fontSize: typeScale.body, fontWeight: weight.semibold},
});
