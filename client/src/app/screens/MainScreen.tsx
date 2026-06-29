/**
 * MainScreen — the enrolled, unlocked app (PLAN.md §2, §3.4, §3.7).
 *
 * Tabs: Feed | Channels | Messages | Moderation Log.
 * Feed: post composer, sort/tag controls, vote on posts, tap to open thread.
 * Channels: list channels, create new channel, open channel for reading/broadcasting.
 * Messages: DM inbox and conversation view.
 */
import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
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

/** Total comments in a thread, including nested replies. */
function countComments(nodes: CommentNode[]): number {
  return nodes.reduce((sum, n) => sum + 1 + countComments(n.children), 0);
}
import {colors, space, radius, type as typeScale, weight, fontSerif} from '../../ui/theme';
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
import {KeyBackupScreen} from './KeyBackupScreen';
import {GradientAvatar, type AvatarShape} from '../../ui/GradientAvatar';
import type {GradientSpec} from '../../media/gradient';
import {useTheme} from '../../ui/theme';
import {GuideAndLog, type LogPostOpenInfo} from './GuideAndLog';
import {LogPostView} from './LogPostView';
import type {PinnedCommentHistory} from '../../feed/pinned';
import type {DraftStoreApi, Draft} from '../../feed/drafts';
import type {PostLabel} from '../../feed/labels';

type Tab = 'feed' | 'channels' | 'log';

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
  onSubmit: (content: string, tags: string[], title?: string, label?: PostLabel, contentWarning?: string) => void;
  onSendDm: (peer: string, text: string) => void;
  onVote: (postId: string, authorPubkey: string, direction: VoteDirection) => void;
  onVotePoll?: (pollId: string, optionIds: string[]) => void;
  onCreatePoll?: (question: string, options: {id: string; label: string}[], type: 'singlechoice' | 'multiplechoice', endsAt?: number) => void;
  onUploadImage?: (base64: string) => Promise<import('../../nostr/imeta').ImageMeta>;
  onCreateChannel: (meta: ChannelMetadata) => void;
  onPostToChannel: (channelId: string, content: string) => void;
  /** Owner: edit a channel's metadata (name/about/gradient). */
  onEditChannel?: (channelId: string, meta: ChannelMetadata) => void;
  /** Owner: open/close comments & reactions on a channel broadcast message. */
  onSetChannelInteractions?: (messageId: string, perm: import('../../channels/interactions').PostInteractions) => void;
  /** React to a channel broadcast message. */
  onReactToChannelMessage?: (messageId: string, messagePubkey: string) => void;
  /** Read the interaction state (comments/reactions) of a channel broadcast message. */
  getChannelMessageInteractions?: (channelId: string, messageId: string) => import('../../channels/interactions').PostInteractions;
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
  onSetPinnedComment?: (postId: string, postAuthorPubkey: string, postKind: number, content: string) => void;
  onGetProfile?: (pubkey: string) => Profile;
  /** Look up a learned display name for a peer's hex pubkey. */
  onGetDisplayName?: (pubkey: string) => string | undefined;
  onGetPinnedHistory?: (postId: string, postAuthor: string) => PinnedCommentHistory;
  onGetGuide?: () => {title: string; content: string; updatedAt?: number} | null;
  onGetModLog?: () => import('../../moderation/modlog').ModLogEntry[];
  /** Resolve the original post + thread behind a mod-log entry (for the Log's full-post view). */
  onGetLogPost?: (targetId: string) => {item: import('../../feed/feed').FeedItem | null; thread: CommentNode[]};
  /** Moderator action on a feed post (hide it, or hide its author globally). */
  onModeratePost?: (postId: string, authorPubkey: string, action: 'hide' | 'hideUser') => void;
  /** Channel-owner action: hide a message/comment within the owner's own channel. */
  onChannelOwnerHide?: (targetId: string, authorPubkey?: string) => void;
  /** Moderator: restore a hidden post/comment, or unhide a user, from the mod log. */
  onModerationRestore?: (
    targetId: string,
    targetType: import('../../moderation/modlog').ModTargetType,
    authorPubkey?: string,
  ) => void;
  draftStore?: DraftStoreApi;
  onSetDisplayName?: (name: string) => void;
  /** Set or change the viewer's identity gradient. */
  onSetGradient?: (spec: import('../../media/gradient').GradientSpec) => void;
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
  /** Export the raw hex secret key for the paper-key backup flow (PIN-gated in the UI). */
  onExportPrivkey?: () => Promise<string>;
  /** Emergency wipe — destroys all local data. */
  onWipe?: () => void;
  /** Load the list of enrolled communities for the Settings community switcher. */
  onLoadCommunities?: () => Promise<{list: import('../../communities/communityStore').EnrolledCommunity[]; activeId: string | null}>;
  /** Switch the active community (triggers relay reconnect). */
  onSwitchCommunity?: (id: string) => void;
  /** Load the multi-identity key ring for the Settings identity switcher. */
  onLoadKeySlots?: () => Promise<{slots: import('../../keys/keyRing').KeySlot[]; activeId: string | null}>;
  /** Switch the active identity by key-ring slot id. */
  onSwitchIdentity?: (slotId: string) => void;
  /** Start onboarding to add a new identity. */
  onAddIdentity?: () => void;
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
  onCreateGroup?: (meta: ChannelMetadata, closed?: boolean, isPrivate?: boolean, broadcast?: boolean) => void;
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
  /** Admin: open/close comments & reactions on a broadcast-group post. */
  onSetGroupInteractions?: (groupId: string, messageId: string, perm: import('../../channels/interactions').PostInteractions) => void;
  /** React to a broadcast-group post. */
  onReactToGroupMessage?: (groupId: string, messageId: string, messagePubkey: string) => void;
  /** Read the interaction state (comments/reactions) of a broadcast-group post. */
  getGroupPostInteractions?: (groupId: string, messageId: string) => import('../../channels/interactions').PostInteractions;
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
  /** Relay rejection message from the last failed publish (e.g. rate-limited). */
  lastPublishError?: string;
  /** NIP-51 kind-10003 bookmarked post ids. */
  bookmarkedPostIds?: readonly string[];
  /** Toggle bookmark state for a post (adds if not bookmarked, removes if already bookmarked). */
  onToggleBookmark?: (postId: string) => void;
  /** Submit a user report (kind-1984) for a post to the relay/organizers. Shows reason prompt. */
  onReportPost?: (postId: string, authorPubkey: string) => void;
  /** Moderator: lock/unlock a thread (no new comments while locked). */
  onModeratorLock?: (postId: string, authorPubkey: string, lock: boolean) => void;
  /** Moderator: re-tag a post's type label. */
  onModeratorRetag?: (postId: string, authorPubkey: string, label: PostLabel) => void;
  /** Moderator: pin/unpin a post to the top of the feed. */
  onModeratorPin?: (postId: string, authorPubkey: string, pin: boolean) => void;
  /** Post ids a moderator has locked (their comment composer is closed). */
  lockedPostIds?: readonly string[];
  /** Post ids a moderator has pinned to the top of the feed. */
  pinnedPostIds?: readonly string[];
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
  onEditChannel,
  onSetChannelInteractions,
  onReactToChannelMessage,
  getChannelMessageInteractions,
  allowVoice,
  onPostVoice,
  subscribedChannelIds,
  onSubscribeChannel,
  onUnsubscribeChannel,
  onGetThread,
  onGetChannelMessages,
  onComment,
  onSetPinnedComment,
  onGetProfile,
  onGetPinnedHistory,
  onGetGuide,
  onGetModLog,
  onGetLogPost,
  onModeratePost,
  onChannelOwnerHide,
  onModerationRestore,
  draftStore,
  onSetDisplayName,
  onSetGradient,
  onGetDisplayName,
  pinEnabled,
  onSetPinEnabled,
  onVerifyPin,
  onExportPrivkey,
  onWipe,
  onGetEvent,
  onGetChannelThread,
  onPostChannelComment,
  onLoadCommunities,
  onSwitchCommunity,
  onLoadKeySlots,
  onSwitchIdentity,
  onAddIdentity,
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
  onSetGroupInteractions,
  onReactToGroupMessage,
  getGroupPostInteractions,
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
  lastPublishError,
  bookmarkedPostIds = [],
  onToggleBookmark,
  onReportPost,
  onModeratorLock,
  onModeratorRetag,
  onModeratorPin,
  lockedPostIds = [],
  pinnedPostIds = [],
}: MainScreenProps): React.JSX.Element {
  const {colorMode, setColorMode} = useTheme();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [keyBackupOpen, setKeyBackupOpen] = useState(false);
  const [tab, setTab] = useState<Tab>('feed');
  const feedListRef = useRef<FlatList<FeedItem>>(null);
  const feedScroll = useScrollChrome();
  const [sort, setSort] = useState<SortMode>('hot');
  const [feedLimit, setFeedLimit] = useState(25);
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
  // Reset feed pagination whenever search/sort/tags change (declared after searchActive/searchQuery).
  useEffect(() => { setFeedLimit(25); }, [sort, searchActive, searchQuery, selectedTags]);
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
  /** The mod-log entry whose full-post view (Overlay B) is open, or null. */
  const [logPostInfo, setLogPostInfo] = useState<LogPostOpenInfo | null>(null);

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
  const [channelFilter, setChannelFilter] = useState<'all' | 'dms' | 'public' | 'private' | 'group'>('all');
  // Groups (NIP-29): open group view; subscribes to the group's scoped events while mounted.
  const [openGroupId, setOpenGroupId] = useState<string | null>(null);
  useEffect(() => {
    if (!openGroupId) return;
    onOpenGroup?.(openGroupId);
    return () => onCloseGroup?.(openGroupId);
  }, [openGroupId, onOpenGroup, onCloseGroup]);

  // Tag chips: selected → pinned community tags → rest by frequency.
  // Gated on the feed tab AND memoised so feedTags()/sort/search never run while the user is on the
  // Messages/Log/Settings tabs (where the feed isn't shown) — a relay snapshot there does no feed work.
  const onFeedTab = tab === 'feed';
  const allTagsWithCommunity = useMemo(() => {
    if (!onFeedTab) return {allTags: [] as {tag: string; count: number}[], communityTagSet: new Set<string>(), pinCommunity: true};
    const allTags = feedTags(feed.items);
    const communityTagSet = new Set(tagPolicy?.communityTags ?? []);
    const pinCommunity = tagPolicy?.pinCommunityTags !== false;
    const extraCommunityTags = (tagPolicy?.communityTags ?? [])
      .filter(t => !allTags.find(tc => tc.tag === t))
      .map(t => ({tag: t, count: 0}));
    return {allTags: [...allTags, ...extraCommunityTags], communityTagSet, pinCommunity};
  }, [onFeedTab, feed.items, tagPolicy]);
  const {allTags, communityTagSet, pinCommunity} = allTagsWithCommunity;
  const orderedTags = useMemo(() => [
    ...selectedTags.map(t => allTags.find(tc => tc.tag === t) ?? {tag: t, count: 0}),
    ...(pinCommunity
      ? allTags.filter(tc => !selectedTags.includes(tc.tag) && communityTagSet.has(tc.tag))
      : []),
    ...allTags.filter(tc => !selectedTags.includes(tc.tag) && (!pinCommunity || !communityTagSet.has(tc.tag))),
  ], [allTags, communityTagSet, pinCommunity, selectedTags]);

  // searched/arranged are memoised + feed-tab-gated: FlatList gets a stable `data` reference when
  // sort/tags/feed haven't changed, and no sort/search work runs on other tabs.
  // Locked/pinned id sets (stable per snapshot) — drive the feed pin-float, the moderator menu
  // toggle labels, and the locked-thread composer gate.
  const lockedSet = useMemo(() => new Set(lockedPostIds), [lockedPostIds]);
  const pinnedSet = useMemo(() => new Set(pinnedPostIds), [pinnedPostIds]);
  const searched = useMemo(
    () => (!onFeedTab ? [] : searchActive ? searchFeed(feed.items, searchQuery, searchTimeRange) : feed.items),
    [onFeedTab, feed.items, searchActive, searchQuery, searchTimeRange],
  );
  const arranged = useMemo(() => {
    if (!onFeedTab) return searched;
    const base = arrangeFeed(searched, {tags: selectedTags, sort});
    // Moderator-pinned posts float to the top regardless of the active hot/new sort.
    if (!pinnedSet.size) return base;
    return [...base.filter(i => pinnedSet.has(i.id)), ...base.filter(i => !pinnedSet.has(i.id))];
  }, [onFeedTab, searched, selectedTags, sort, pinnedSet]);
  // Paginated slice of arranged — default 25 items, "Load more" adds 25 at a time.
  const pagedItems = useMemo(() => arranged.slice(0, feedLimit), [arranged, feedLimit]);
  const hasMoreFeed = onFeedTab && arranged.length > feedLimit;

  // Return-to-reading: remember which post the user opened (by id, not index — the live feed can
  // re-sort while the thread is open) so Back re-centres THAT post in the viewport. The feed list
  // stays mounted (laid out under the thread overlay), so this is a pure scroll — no list re-render.
  const lastReadIdRef = useRef<string | null>(null);
  const prevOpenPostRef = useRef<FeedItem | null>(null);
  // Latest paged items in a ref so the Back effect resolves the post's CURRENT index without
  // re-subscribing on every snapshot.
  const pagedItemsRef = useRef(pagedItems);
  pagedItemsRef.current = pagedItems;
  const openPostFromFeed = useCallback((item: FeedItem) => {
    lastReadIdRef.current = item.id;
    setOpenPost(item);
  }, []);
  useEffect(() => {
    const wasOpen = prevOpenPostRef.current;
    prevOpenPostRef.current = openPost;
    if (wasOpen && !openPost && lastReadIdRef.current) {
      const id = lastReadIdRef.current;
      lastReadIdRef.current = null;
      const index = pagedItemsRef.current.findIndex(p => p.id === id);
      if (index < 0) return; // opened from a profile/embed, or scrolled out of the paged window
      // Centre the just-read post in the viewport. animated:false is deterministic — an animated
      // scroll can be cancelled by the ~250ms relay re-render mid-flight. Retry across a few frames
      // because the list needs a tick to re-settle after the thread overlay unmounts.
      const centre = (): void => {
        try {
          feedListRef.current?.scrollToIndex({index, viewPosition: 0.5, animated: false});
        } catch {
          // FeedList's onScrollToIndexFailed handles the rare not-yet-measured index.
        }
      };
      requestAnimationFrame(centre);
      setTimeout(centre, 150);
      setTimeout(centre, 400);
    }
  }, [openPost]);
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
    setOpenPeer(pubkey);
  };
  const openChannel = channels.find(c => c.id === openChannelId) ?? null;

  // These delegate to the runtime and do full store scans producing fresh objects. Memoise them on
  // [open-id, feed] (feed identity changes once per snapshot) so they recompute only when the store
  // actually changed — NOT on every local re-render (composer keystrokes, expand/collapse). The
  // callbacks are excluded from deps: they delegate to the current runtime, and including their
  // ever-changing identity would defeat the memo.
  /* eslint-disable react-hooks/exhaustive-deps */
  const channelMsgs = useMemo(
    () => (openChannelId ? onGetChannelMessages(openChannelId) : []),
    [openChannelId, feed],
  );
  const threadNodes: CommentNode[] = useMemo(
    () => (openPost ? onGetThread(openPost.id) : []),
    [openPost, feed],
  );
  const pinnedHistory = useMemo(
    () => (openPost && onGetPinnedHistory ? onGetPinnedHistory(openPost.id, openPost.authorPubkey) : null),
    [openPost, feed],
  );
  const guide = useMemo(() => (tab === 'log' ? onGetGuide?.() ?? null : null), [tab, feed]);
  // Mod log is a full store scan — compute only while the Log tab is open, once per snapshot.
  const modLog = useMemo(() => (tab === 'log' ? onGetModLog?.() ?? [] : []), [tab, feed]);
  // The original post + thread behind the open mod-log entry (Overlay B). Resolved lazily.
  const logPost = useMemo(
    () => (logPostInfo && onGetLogPost ? onGetLogPost(logPostInfo.targetId) : null),
    [logPostInfo, feed],
  );
  // The viewer's own profile (a store scan) is read by the header avatar AND the settings sheet.
  // Build it once per snapshot instead of 3× per render.
  const myProfile = useMemo(
    () => (currentUserPubkey && onGetProfile ? onGetProfile(currentUserPubkey) : undefined),
    [currentUserPubkey, feed],
  );

  // Memoised tab *elements*: when a relay snapshot re-renders MainScreen, these keep the same element
  // reference (unless their own data changed), so React skips reconciling the whole subtree. Callbacks
  // are intentionally excluded from deps — they delegate to the current runtime and would otherwise
  // change identity every App render, defeating the memo.
  // DMs render as an overlay (no dedicated tab — access via Profile → Message)
  const messagesContent = useMemo(() => {
    if (openPeer === null) return null;
    return openConversation ? (
      <ConversationView
        conversation={openConversation}
        selfPubkey={currentUserPubkey ?? ''}
        peerDisplayName={onGetDisplayName ? onGetDisplayName(openConversation.peer) : undefined}
        peerGradient={onGetProfile?.(openConversation.peer)?.gradient}
        onSend={text => onSendDm(openConversation.peer, text)}
        onBack={() => setOpenPeer(null)}
        onGetEvent={onGetEvent}
      />
    ) : (
      <InboxList
        conversations={inbox}
        onOpen={setOpenPeer}
        getPeerName={pubkey => onGetDisplayName?.(pubkey)}
        getPeerGradient={pubkey => onGetProfile?.(pubkey)?.gradient}
      />
    );
  }, [openPeer, openConversation, inbox, currentUserPubkey]);

  const logContent = useMemo(() => {
    if (tab !== 'log') return null;
    return (
      <GuideAndLog
        log={feed.log}
        isModerator={isModerator}
        guideText={guide?.content}
        guideTitle={guide?.title}
        guideUpdatedAt={guide?.updatedAt}
        entries={modLog}
        getProfile={onGetProfile}
        onOpenLogPost={info => setLogPostInfo(info)}
        onRestore={onModerationRestore}
      />
    );
  }, [tab, feed.log, feed.items, isModerator, guide, modLog]);
  /* eslint-enable react-hooks/exhaustive-deps */

  // Feed chrome (compose bar + sort/tag filters) lives INSIDE the feed list as its header,
  // so it simply scrolls away with the content and sits at the top — no show/hide animation.
  // Only built on the feed tab so its tag-chip mapping never runs while another tab is open.
  const feedChrome = !onFeedTab ? null : (
    <View style={styles.chromeWrapper}>
      {/* Composer row */}
      <Pressable style={styles.composerRow} onPress={startNewPost}>
        <GradientAvatar
          gradient={myProfile?.gradient}
          seed={currentUserPubkey ?? ''}
          size={32}
        />
        <Text style={styles.composerPlaceholder} numberOfLines={1}>Share an idea…</Text>
        {draftStore && (
          <Pressable style={styles.composerAction} onPress={() => { void openDrafts(); }} hitSlop={8}>
            <Text style={styles.composerActionText}>Drafts</Text>
          </Pressable>
        )}
        {allowVoice && onPostVoice && (
          <Pressable
            style={styles.composerAction}
            accessibilityLabel="record voice message"
            onPress={() => setVoiceOpen(true)}
            hitSlop={8}>
            <Text style={styles.composerActionText}>🎙️</Text>
          </Pressable>
        )}
        <Pressable style={styles.composerAction} onPress={() => setSearchActive(true)} hitSlop={8}>
          <Text style={styles.composerActionText}>🔍</Text>
        </Pressable>
      </Pressable>
      {!!lastPublishError && (
        <Text style={styles.publishError} numberOfLines={2}>{lastPublishError}</Text>
      )}
      {/* Filter bar: sort + tags */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.filterRow}
        contentContainerStyle={styles.filterContent}>
        {(['hot', 'new'] as SortMode[])
          .sort((a: SortMode) => (a === sort ? -1 : 1))
          .map((mode: SortMode) => (
            <Pressable
              key={mode}
              style={[styles.sortChip, sort === mode && styles.sortChipActive]}
              onPress={() => setSort(mode)}>
              <Text style={[styles.sortChipText, sort === mode && styles.sortChipTextActive]}>
                {sort === mode ? '✓ ' : ''}{mode === 'hot' ? 'Rising' : 'New'}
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

  // Throttle the activity ping: at most once per 2 s so it doesn't block JS on every touch.
  const lastActivityRef = React.useRef(0);
  const handleTouchStart = React.useCallback((): void => {
    const now = Date.now();
    if (now - lastActivityRef.current > 2000) {
      lastActivityRef.current = now;
      onUserActivity?.();
    }
  }, [onUserActivity]);

  // "Load more" footer rendered inside FeedList when there are hidden items.
  const loadMoreFooter = hasMoreFeed ? (
    <Pressable style={styles.loadMoreBtn} onPress={() => setFeedLimit(n => n + 25)}>
      <Text style={styles.loadMoreText}>Load more</Text>
    </Pressable>
  ) : null;

  // Profile overlay — memoised so relay snapshots don't re-render it (same pattern as messagesContent).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const profileContent = useMemo(() => {
    if (!openProfile) return null;
    return (
      <View style={[styles.flex, styles.profileOverlay]}>
        <Pressable style={styles.backBtn} onPress={() => setOpenProfile(null)}>
          <Text style={styles.backText}>← Back</Text>
        </Pressable>
        <ProfileScreen
          profile={openProfile}
          ideaCount={openProfile.ideaCount}
          editable={openProfile.pubkey === currentUserPubkey}
          onSaveName={openProfile.pubkey === currentUserPubkey ? onSetDisplayName : undefined}
          onSetGradient={openProfile.pubkey === currentUserPubkey ? onSetGradient : undefined}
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
    );
  }, [openProfile, currentUserPubkey]);

  return (
    <SafeAreaView style={styles.root} onTouchStart={handleTouchStart}>
      <View style={styles.header}>
        <Pressable onPress={() => setSettingsOpen(true)} hitSlop={8}>
          <Text style={styles.stiqTitle}>
            Stiq<Text style={styles.stiqDot}>.</Text>
          </Text>
        </Pressable>
        <View style={styles.headerCenter}>
          <View style={[styles.syncDot, isOnline(connection) ? styles.syncDotOn : connection === 'disconnected' || connection === 'offline' ? styles.syncDotOff : styles.syncDotWaiting]} />
          <Text style={styles.syncLabel}>{isOnline(connection) ? 'Tor' : connection === 'starting-tor' ? 'Starting…' : connection === 'connecting-bridge' ? 'Bridge…' : 'Offline'}</Text>
        </View>
        {myProfile && (
          <Pressable
            accessibilityLabel="Your identity"
            hitSlop={8}
            onPress={() => setOpenProfile(myProfile)}>
            <GradientAvatar
              gradient={myProfile.gradient}
              seed={myProfile.npub}
              size={30}
              ring
            />
          </Pressable>
        )}
      </View>
      <SettingsScreen
        visible={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        profile={myProfile}
        onOpenProfile={() => {
          if (myProfile) {
            setOpenProfile(myProfile);
          }
        }}
        onOpenDrafts={() => { void openDrafts(); }}
        onOpenKeyBackup={
          onExportPrivkey && onVerifyPin
            ? () => { setSettingsOpen(false); setKeyBackupOpen(true); }
            : undefined
        }
        colorMode={colorMode}
        onSetColorMode={setColorMode}
        pinEnabled={pinEnabled}
        onSetPinEnabled={onSetPinEnabled}
        onVerifyPin={onVerifyPin}
        onWipe={onWipe}
        onLoadCommunities={onLoadCommunities}
        onSwitchCommunity={onSwitchCommunity}
        onLoadKeySlots={onLoadKeySlots}
        onSwitchIdentity={onSwitchIdentity}
        onAddIdentity={onAddIdentity}
        onGetBlossomEndpoint={onGetBlossomEndpoint}
        onSetBlossomEndpoint={onSetBlossomEndpoint}
      />

      <KeyBackupScreen
        visible={keyBackupOpen}
        onClose={() => setKeyBackupOpen(false)}
        colorMode={colorMode}
        onVerifyPin={onVerifyPin}
        onExportPrivkey={onExportPrivkey}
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
      {tab === 'feed' && (
      <>
        {/* Feed list stays fully mounted AND laid out while a thread is open (the thread renders as
            an absolute overlay below). On Android `display:none` resets a FlatList's scroll offset,
            so we must NOT hide it — keeping it laid out preserves the native scroll position and lets
            scrollToIndex re-centre the just-read post on Back. */}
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
            items={pagedItems}
            header={!searchActive ? feedChrome : null}
            footer={loadMoreFooter}
            sendStatus={sendStatus}
            onScroll={feedScroll.onScroll}
            onVote={onVote}
            onVotePoll={onVotePoll}
            onLookupEvent={onGetEvent}
            onOpenNostrPost={id => {
              const item = feed.items.find(f => f.id === id);
              if (item) setOpenPost(item);
            }}
            onItemPress={openPostFromFeed}
            onRetry={onRetry}
            onCancel={onCancelSend}
            onAuthorPress={onGetProfile ? pubkey => {
              const p = onGetProfile(pubkey);
              setOpenProfile(p);
            } : undefined}
            isModerator={isModerator}
            onModeratePost={onModeratePost}
            lockedIds={lockedSet}
            pinnedIds={pinnedSet}
            onModeratorLock={onModeratorLock}
            onModeratorRetag={onModeratorRetag}
            onModeratorPin={onModeratorPin}
            bookmarkedPostIds={bookmarkedPostIds}
            onToggleBookmark={onToggleBookmark}
            onReportPost={onReportPost}
          />
          <JumpButton
            visible={feedScroll.showJump}
            direction="up"
            onPress={() => feedListRef.current?.scrollToOffset({offset: 0, animated: true})}
          />
        </View>
        {openPost && (
        <View style={[styles.flex, styles.threadOverlay]}>
          <View style={styles.threadHeader}>
            <Pressable style={styles.backBtn} onPress={() => { setOpenPost(null); setReplyTarget(null); }}>
              <Text style={styles.backText}>← Back</Text>
            </Pressable>
          </View>
          <ThreadView
            nodes={threadNodes}
            onReply={node => setReplyTarget(node)}
            getAuthorName={ev => onGetProfile?.(ev.pubkey)?.name ?? null}
            getAuthorGradient={ev => onGetProfile?.(ev.pubkey)?.gradient}
            onAuthorPress={onGetProfile ? pubkey => setOpenProfile(onGetProfile(pubkey)) : undefined}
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
                  {/* Author — gradient identity + display name above shortened npub. Tap to open profile. */}
                  <Pressable
                    style={styles.postAuthorRow}
                    onPress={() => {
                      if (onGetProfile) setOpenProfile(onGetProfile(openPost.authorPubkey));
                    }}
                    hitSlop={6}>
                    <GradientAvatar
                      gradient={onGetProfile?.(openPost.authorPubkey)?.gradient}
                      seed={openPost.author}
                      size={44}
                    />
                    <View style={styles.postAuthorText}>
                      {onGetProfile?.(openPost.authorPubkey)?.name?.trim() ? (
                        <>
                          <Text style={styles.postAuthorName} numberOfLines={1}>
                            {onGetProfile(openPost.authorPubkey).name!.trim()}
                          </Text>
                          <Text style={styles.postAuthorNpub} numberOfLines={1}>
                            {`${openPost.author.slice(0, 12)}…${openPost.author.slice(-4)}`}
                          </Text>
                        </>
                      ) : (
                        <Text style={styles.postAuthorNpubOnly} numberOfLines={1}>
                          {`${openPost.author.slice(0, 12)}…${openPost.author.slice(-4)}`}
                        </Text>
                      )}
                    </View>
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
                  {/* Vote + date */}
                  <View style={styles.postDetailFooter}>
                    <Pressable
                      style={styles.postVoteBtn}
                      hitSlop={8}
                      onPress={() => onVote(openPost.id, openPost.authorPubkey, 'up')}>
                      <Text style={styles.postVoteArrow}>▲</Text>
                      <Text style={styles.postVoteText}>
                        {openPost.score > 0 ? `+${openPost.score}` : openPost.score}
                      </Text>
                    </Pressable>
                    <Text style={styles.postBodyMeta}>
                      {new Date(openPost.createdAt * 1000).toLocaleDateString(undefined, {year: 'numeric', month: 'short', day: 'numeric'})}
                    </Text>
                  </View>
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
                  <Text style={styles.commentsDividerText}>COMMENTS</Text>
                  <Text style={styles.commentsDividerCount}>· {countComments(threadNodes)}</Text>
                  <View style={styles.commentsDividerRule} />
                </View>
              </View>
            }
          />
          {lockedSet.has(openPost.id) ? (
            <View style={styles.lockedComposer}>
              <Text style={styles.lockedComposerText}>🔒 This thread is locked. No new comments.</Text>
            </View>
          ) : (
            <>
              {onComment && (
                <CommentComposer
                  placeholder={replyTarget ? `Reply to comment…` : 'Add a comment…'}
                  submitLabel={replyTarget ? 'Reply' : 'Comment'}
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
                    submitLabel="Pin note"
                    onSubmit={text => onSetPinnedComment(openPost.id, openPost.authorPubkey, openPost.kind, text)}
                  />
                </View>
              )}
            </>
          )}
        </View>
        )}
      </>
      )}

      {/* ── Channels tab ── */}
      {tab === 'channels' && !openChannelId && !openGroupId && !showCreateChannel && (
        <View style={styles.flex}>
          {/* Header: "Channels" title + new-DM icon + "+ New" button */}
          <View style={styles.channelHeader}>
            <Text style={styles.channelHeading}>Channels</Text>
            <View style={styles.channelHeaderActions}>
              <Pressable style={styles.channelNewDmBtn} onPress={() => setTab('feed')}>
                <Text style={styles.channelNewDmIcon}>✏️</Text>
              </Pressable>
              <Pressable style={styles.newChannelBtn} onPress={() => setShowCreateChannel(true)}>
                <Text style={styles.newChannelText}>+ New</Text>
              </Pressable>
            </View>
          </View>

          {/* Unified channel+DM list */}
          <ChannelList
            channels={channels}
            groups={groups}
            inbox={inbox}
            filter={channelFilter}
            currentUserPubkey={currentUserPubkey}
            subscribedIds={subscribedChannelIds}
            onGetGroupState={onGetGroupState ? id => onGetGroupState(id) ?? undefined : undefined}
            onOpenChannel={id => { setChannelDetailOpen(false); setOpenChannelId(id); }}
            onOpenGroup={id => setOpenGroupId(id)}
            onOpenDm={peer => setOpenPeer(peer)}
            onGetDisplayName={onGetDisplayName ? p => onGetDisplayName(p) ?? null : undefined}
            onGetProfile={onGetProfile}
          />

          {/* Filter bar: All / DMs / Public / Private / Group */}
          <View style={styles.channelFilterBar}>
            {([
              {key: 'all',     label: 'All'},
              {key: 'dms',     label: 'DMs'},
              {key: 'public',  label: 'Public'},
              {key: 'private', label: 'Private'},
              {key: 'group',   label: 'Group'},
            ] as const).map(({key, label}) => (
              <Pressable
                key={key}
                style={[styles.channelFilterChip, channelFilter === key && styles.channelFilterChipActive]}
                onPress={() => setChannelFilter(key)}>
                <Text style={[styles.channelFilterText, channelFilter === key && styles.channelFilterTextActive]}>
                  {label}
                </Text>
              </Pressable>
            ))}
          </View>
        </View>
      )}
      {tab === 'channels' && openGroupId && (
        <GroupView
          groupId={openGroupId}
          name={onGetGroupState?.(openGroupId)?.name ?? groups.find(g => g.id === openGroupId)?.name ?? 'group'}
          about={onGetGroupState?.(openGroupId)?.about}
          closed={onGetGroupState?.(openGroupId)?.closed}
          isPrivate={onGetGroupState?.(openGroupId)?.private}
          gradient={onGetGroupState?.(openGroupId)?.gradient}
          broadcast={onGetGroupState?.(openGroupId)?.broadcast}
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
          getMessageInteractions={mid => getGroupPostInteractions?.(openGroupId, mid) ?? {comments: false, reactions: false}}
          onSetMessageInteractions={(mid, perm) => onSetGroupInteractions?.(openGroupId, mid, perm)}
          onReactToMessage={(mid, pk) => onReactToGroupMessage?.(openGroupId, mid, pk)}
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
            onCreate={(meta, kind, closed, isPrivate, broadcast) => {
              if (kind === 'group' && onCreateGroup) {
                onCreateGroup(meta, closed, isPrivate, broadcast);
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
            canModerate={openChannel.owner === currentUserPubkey}
            onModerate={(id, authorPubkey) => onChannelOwnerHide?.(id, authorPubkey)}
            getAuthorName={pubkey => onGetProfile?.(pubkey)?.name}
            getAuthorGradient={pubkey => onGetProfile?.(pubkey)?.gradient}
            getMessageInteractions={mid => getChannelMessageInteractions?.(openChannel.id, mid) ?? {comments: false, reactions: false}}
            onSetMessageInteractions={onSetChannelInteractions}
            onReactToMessage={onReactToChannelMessage}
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
            isOwner={openChannel.owner === currentUserPubkey}
            onSaveChannel={meta => onEditChannel?.(openChannel.id, meta)}
            onOpenOwner={onGetProfile ? pubkey => {
              setChannelDetailOpen(false);
              setOpenProfile(onGetProfile(pubkey));
            } : undefined}
          />
        </View>
      )}

      {/* ── DM overlay (accessed via Profile → Message, not a dedicated tab) ── */}
      {messagesContent && (
        <View style={styles.dmOverlay}>
          {messagesContent}
        </View>
      )}

      {/* ── Profile overlay ── */}
      {profileContent}

      {/* ── Moderation / guide log tab ── */}
      {logContent}

      {/* ── Log full-post view (Overlay B): the original post behind a mod-log entry ── */}
      {logPostInfo && (() => {
        const item = logPost?.item ?? null;
        const npub = item?.author ?? '';
        const shortNpub = npub ? `${npub.slice(0, 12)}…${npub.slice(-4)}` : '';
        const authorName =
          (item && onGetProfile?.(item.authorPubkey)?.name?.trim()) || item?.authorName || shortNpub || 'Unknown';
        return (
          <LogPostView
            kindLabel={logPostInfo.kindLabel}
            onClose={() => setLogPostInfo(null)}
            banner={{tone: logPostInfo.bannerTone, text: logPostInfo.bannerText, reason: logPostInfo.bannerReason}}
            label={item?.label}
            title={item?.title}
            authorName={authorName}
            authorNpub={shortNpub}
            authorGradient={item ? onGetProfile?.(item.authorPubkey)?.gradient : undefined}
            authorSeed={npub || logPostInfo.targetId}
            at={item ? logRelAge(item.createdAt) : ''}
            body={item?.content ?? ''}
            score={item?.score ?? 0}
            commentCount={item?.commentCount ?? logPost?.thread.length ?? 0}
            threadNodes={logPost?.thread ?? []}
            getAuthorName={ev => onGetProfile?.(ev.pubkey)?.name ?? null}
            getAuthorGradient={ev => onGetProfile?.(ev.pubkey)?.gradient}
            onAuthorPress={onGetProfile ? pubkey => { setLogPostInfo(null); setOpenProfile(onGetProfile(pubkey)); } : undefined}
            composer={
              logPostInfo.composerClosed || !item || !onComment
                ? {mode: 'closed', text: logPostInfo.closedText}
                : {
                    mode: 'open',
                    onSubmit: text =>
                      onComment(text, item.id, item.authorPubkey, item.kind, item.id, item.authorPubkey, item.kind),
                  }
            }
          />
        );
      })()}
    </SafeAreaView>
  );
}

/** Compact relative age ("25m" / "3h" / "2d") for the Log full-post view header. */
function logRelAge(tsSeconds: number): string {
  const mins = Math.max(0, Math.round(Date.now() / 1000 / 60 - tsSeconds / 60));
  if (mins < 1) return 'now';
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  return `${Math.floor(hrs / 24)}d`;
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

// ── ChannelList ────────────────────────────────────────────────────────────────
// Unified list of DMs (circles), NIP-29 groups (hexagons), public channels
// (rounded squares) and private groups (diamonds). Matches the design spec exactly.

type ChFilter = 'all' | 'dms' | 'public' | 'private' | 'group';

type ChListItem =
  | {_kind: 'header'; label: string}
  | {_kind: 'dm';      peer: string; name: string; preview: string; lastAt: number; gradient?: GradientSpec | null}
  | {_kind: 'channel'; id: string;   name: string; about?: string;  isOwner: boolean; gradient?: GradientSpec | null}
  | {_kind: 'group';   id: string;   name: string; members: number; isAdmin: boolean; isPrivate: boolean; gradient?: GradientSpec | null};

function relativeTime(ts: number): string {
  const diff = Math.floor((Date.now() / 1000) - ts);
  if (diff < 60)       return 'now';
  if (diff < 3600)     return `${Math.floor(diff / 60)}m`;
  if (diff < 86400)    return `${Math.floor(diff / 3600)}h`;
  return `${Math.floor(diff / 86400)}d`;
}

function ChannelList({
  channels,
  groups,
  inbox,
  filter,
  currentUserPubkey,
  subscribedIds,
  onGetGroupState,
  onOpenChannel,
  onOpenGroup,
  onOpenDm,
  onGetDisplayName,
  onGetProfile,
}: {
  channels: Channel[];
  groups: GroupSummary[];
  inbox: Conversation[];
  filter: ChFilter;
  currentUserPubkey: string | null;
  subscribedIds?: string[];
  onGetGroupState?: (id: string) => GroupState | undefined;
  onOpenChannel: (id: string) => void;
  onOpenGroup: (id: string) => void;
  onOpenDm: (peer: string) => void;
  onGetDisplayName?: (pubkey: string) => string | null;
  onGetProfile?: (pubkey: string) => {gradient?: GradientSpec | null} | null;
}): React.JSX.Element {
  const subs = new Set(subscribedIds ?? []);

  // Build unified flat list based on active filter
  const items: ChListItem[] = [];

  // ── DMs ────────────────────────────────────────────────────────────────────
  const showDms = filter === 'all' || filter === 'dms';
  const dmItems: ChListItem[] = inbox.map(conv => ({
    _kind: 'dm' as const,
    peer: conv.peer,
    name: onGetDisplayName?.(conv.peer) ?? conv.peerNpub.slice(0, 16) + '…',
    preview: conv.preview,
    lastAt: conv.lastAt,
    gradient: onGetProfile?.(conv.peer)?.gradient ?? null,
  }));

  // ── Public NIP-53 channels ─────────────────────────────────────────────────
  const showPublic = filter === 'all' || filter === 'public';
  const ownedChannels = channels.filter(c => c.owner === currentUserPubkey);
  const otherChannels = channels.filter(c => c.owner !== currentUserPubkey && subs.has(c.id));
  const channelItems = (filter === 'all' ? [...ownedChannels, ...otherChannels] : channels).map(c => ({
    _kind: 'channel' as const,
    id: c.id,
    name: c.name,
    about: c.about,
    isOwner: c.owner === currentUserPubkey,
    gradient: c.gradient,
  }));

  // ── NIP-29 groups (regular + private) ─────────────────────────────────────
  const showGroups   = filter === 'all' || filter === 'group';
  const showPrivate  = filter === 'all' || filter === 'private';
  const groupItems: ChListItem[] = groups
    .filter(g => {
      const state = onGetGroupState?.(g.id);
      const isPrivate = state?.private ?? false;
      if (filter === 'group')   return !isPrivate;
      if (filter === 'private') return isPrivate;
      return true; // 'all'
    })
    .map(g => {
      const state = onGetGroupState?.(g.id);
      return {
        _kind: 'group' as const,
        id: g.id,
        name: g.name,
        members: g.memberCount,
        isAdmin: g.isAdmin,
        isPrivate: state?.private ?? false,
        gradient: state?.gradient ?? null,
      };
    });

  // ── Owned / admin ("Channels you run") ─────────────────────────────────────
  const runItems: ChListItem[] = [
    ...ownedChannels.filter(() => showPublic).map(c => ({
      _kind: 'channel' as const,
      id: c.id,
      name: c.name,
      about: c.about,
      isOwner: true,
      gradient: c.gradient,
    })),
    ...groups.filter(g => g.isAdmin && (showGroups || showPrivate)).map(g => {
      const state = onGetGroupState?.(g.id);
      return {
        _kind: 'group' as const,
        id: g.id,
        name: g.name,
        members: g.memberCount,
        isAdmin: true,
        isPrivate: state?.private ?? false,
        gradient: state?.gradient ?? null,
      };
    }),
  ];

  // Recent = everything else (non-owned channels + non-admin groups + DMs)
  const nonOwnedChannelItems: ChListItem[] = otherChannels.filter(() => showPublic).map(c => ({
    _kind: 'channel' as const,
    id: c.id,
    name: c.name,
    about: c.about,
    isOwner: false,
    gradient: c.gradient,
  }));
  const nonAdminGroupItems: ChListItem[] = groups
    .filter(g => !g.isAdmin && (showGroups || showPrivate))
    .map(g => {
      const state = onGetGroupState?.(g.id);
      return {
        _kind: 'group' as const,
        id: g.id,
        name: g.name,
        members: g.memberCount,
        isAdmin: false,
        isPrivate: state?.private ?? false,
        gradient: state?.gradient ?? null,
      };
    });

  const recentItems: ChListItem[] = [
    ...(showDms ? dmItems : []),
    ...nonOwnedChannelItems,
    ...nonAdminGroupItems,
  ];

  if (runItems.length > 0) {
    items.push({_kind: 'header', label: '📌 CHANNELS YOU RUN'});
    items.push(...runItems);
  }
  if (recentItems.length > 0) {
    items.push({_kind: 'header', label: 'RECENT'});
    items.push(...recentItems);
  }

  if (items.length === 0) {
    return (
      <View style={styles.empty}>
        <Text style={styles.emptyText}>
          {filter === 'dms' ? 'No direct messages yet.' : 'No channels yet. Tap + New to create one.'}
        </Text>
      </View>
    );
  }

  return (
    <FlatList
      style={styles.flex}
      data={items}
      keyExtractor={(item, i) => {
        if (item._kind === 'header') return `h_${i}`;
        if (item._kind === 'dm') return `dm_${item.peer}`;
        return `${item._kind}_${item.id}`;
      }}
      renderItem={({item}) => {
        // ── Section header ────────────────────────────────────────────────────
        if (item._kind === 'header') {
          return (
            <View style={styles.channelSection}>
              <Text style={styles.channelSectionText}>{item.label}</Text>
            </View>
          );
        }

        // ── DM row ────────────────────────────────────────────────────────────
        if (item._kind === 'dm') {
          return (
            <Pressable style={styles.channelRow} onPress={() => onOpenDm(item.peer)}>
              <GradientAvatar gradient={item.gradient} seed={item.peer} size={44} shape="circle" />
              <View style={styles.channelRowBody}>
                <View style={styles.channelRowTop}>
                  <Text style={styles.channelName} numberOfLines={1}>{item.name}</Text>
                  <Text style={styles.channelTime}>{relativeTime(item.lastAt)}</Text>
                </View>
                <Text style={styles.channelAbout} numberOfLines={1}>{item.preview}</Text>
              </View>
            </Pressable>
          );
        }

        // ── Public channel row ────────────────────────────────────────────────
        if (item._kind === 'channel') {
          return (
            <Pressable style={styles.channelRow} onPress={() => onOpenChannel(item.id)}>
              <GradientAvatar gradient={item.gradient} seed={item.id} size={44} shape="square" />
              <View style={styles.channelRowBody}>
                <View style={styles.channelRowTop}>
                  <Text style={styles.channelName} numberOfLines={1}>{item.name}</Text>
                  {item.isOwner ? (
                    <View style={styles.ownerBadge}><Text style={styles.ownerBadgeText}>OWNER</Text></View>
                  ) : null}
                </View>
                {item.about ? (
                  <Text style={styles.channelAbout} numberOfLines={1}>{item.about}</Text>
                ) : null}
              </View>
            </Pressable>
          );
        }

        // ── Group row ─────────────────────────────────────────────────────────
        const groupShape: AvatarShape = item.isPrivate ? 'diamond' : 'hexagon';
        return (
          <Pressable style={styles.channelRow} onPress={() => onOpenGroup(item.id)}>
            <GradientAvatar gradient={item.gradient} seed={item.id} size={44} shape={groupShape} />
            <View style={styles.channelRowBody}>
              <View style={styles.channelRowTop}>
                <Text style={styles.channelName} numberOfLines={1}>{item.name}</Text>
                {item.isAdmin ? (
                  <View style={styles.ownerBadge}><Text style={styles.ownerBadgeText}>ADMIN</Text></View>
                ) : null}
              </View>
              <Text style={styles.channelAbout} numberOfLines={1}>
                {item.members} member{item.members === 1 ? '' : 's'}
              </Text>
            </View>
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
  // Thread view overlays the (still-laid-out) feed so the feed keeps its native scroll position.
  threadOverlay: {position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: colors.bg, zIndex: 10},
  loadMoreBtn: {alignItems: 'center', paddingVertical: space.lg, paddingHorizontal: space.md},
  loadMoreText: {color: colors.accent, fontSize: typeScale.body, fontWeight: weight.semibold},
  header: {paddingHorizontal: space.md, paddingVertical: space.sm, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'},
  headerCenter: {flexDirection: 'row', alignItems: 'center', gap: 5},
  syncDot: {width: 7, height: 7, borderRadius: 4},
  syncDotOn: {backgroundColor: colors.success},
  syncDotOff: {backgroundColor: colors.danger},
  syncDotWaiting: {backgroundColor: colors.warning},
  syncLabel: {fontSize: 11.5, color: colors.textMuted},
  stiqTitle: {
    fontFamily: fontSerif,
    fontSize: 23,
    fontWeight: weight.bold,
    color: colors.textPrimary,
    letterSpacing: 0.4,
  },
  stiqDot: {color: colors.accent},
  flex: {flex: 1},
  banner: {paddingVertical: 4, alignItems: 'center'},
  bannerOn: {backgroundColor: colors.successBg},
  bannerOff: {backgroundColor: colors.dangerBg},
  bannerText: {fontSize: typeScale.micro + 1, color: '#cfcfcf'},
  tabs: {flexDirection: 'row', borderBottomColor: colors.border, borderBottomWidth: 1},
  tab: {flex: 1, paddingVertical: 11, paddingHorizontal: 8, alignItems: 'center', borderBottomWidth: 2, borderBottomColor: 'transparent', marginBottom: -1},
  tabActive: {borderBottomColor: colors.accent},
  tabText: {color: colors.textSecondary, fontSize: 14},
  tabTextActive: {color: colors.textPrimary, fontWeight: weight.semibold},
  dmOverlay: {position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: colors.bg, zIndex: 15},

  // Animated chrome wrapper
  chromeWrapper: {overflow: 'hidden'},

  // Composer row (new design: avatar + placeholder + action icons)
  composerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    marginHorizontal: 14,
    marginVertical: 10,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  composerPlaceholder: {flex: 1, fontSize: 15, color: colors.textMuted},
  composerAction: {paddingHorizontal: 4},
  composerActionText: {fontSize: typeScale.label, color: colors.textSecondary},
  publishError: {
    marginHorizontal: 14,
    marginBottom: 6,
    fontSize: 12.5,
    color: colors.danger,
    lineHeight: 17,
  },

  // Feed action bar (kept for reference, replaced by composerRow above)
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
  postAuthorRow: {flexDirection: 'row', alignItems: 'center', gap: space.md, marginBottom: space.md},
  postAuthorText: {flexShrink: 1, minWidth: 0},
  postAuthorName: {fontSize: typeScale.body, fontWeight: weight.bold, color: colors.textPrimary},
  postAuthorNpub: {fontSize: typeScale.micro, color: colors.textMuted, fontFamily: 'monospace', marginTop: 1},
  postAuthorNpubOnly: {fontSize: typeScale.caption, color: colors.textSecondary, fontFamily: 'monospace'},
  postDetailFooter: {flexDirection: 'row', alignItems: 'center', gap: space.md, marginTop: space.xs},
  postVoteBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.accentSoft,
    borderRadius: radius.pill,
    paddingHorizontal: space.md,
    paddingVertical: 6,
  },
  postVoteArrow: {fontSize: typeScale.caption, color: colors.accent},
  postVoteText: {fontSize: typeScale.label, color: colors.accent, fontWeight: weight.bold},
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
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.md,
    paddingTop: space.lg,
    paddingBottom: space.sm,
  },
  commentsDividerText: {
    fontSize: typeScale.caption,
    color: colors.textSecondary,
    fontWeight: weight.bold,
    letterSpacing: 0.8,
  },
  commentsDividerCount: {
    fontSize: typeScale.caption,
    color: colors.textMuted,
    fontWeight: weight.semibold,
  },
  commentsDividerRule: {
    flex: 1,
    height: 1,
    backgroundColor: colors.border,
    marginLeft: space.xs,
  },

  // Filter row (sort + tags merged)
  filterRow: {flexGrow: 0, flexShrink: 0},
  filterContent: {paddingHorizontal: 14, paddingVertical: 6, gap: 6, alignItems: 'center'},
  sortChip: {
    paddingVertical: 5,
    paddingHorizontal: 12,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    marginRight: 2,
  },
  sortChipActive: {backgroundColor: colors.accentSoft, borderColor: colors.accent},
  sortChipText: {color: colors.textSecondary, fontSize: 13, fontWeight: weight.semibold},
  sortChipTextActive: {color: colors.accent},
  filterSep: {width: 1, height: 16, backgroundColor: colors.border, marginHorizontal: 2},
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
    borderWidth: 1,
    borderColor: colors.border,
    marginRight: 2,
  },
  tagChipActive: {backgroundColor: colors.accentSoft, borderColor: colors.accent},
  tagChipText: {color: colors.textSecondary, fontSize: 13},
  tagChipTextActive: {color: colors.accent},

  // Channels — pixel-matched to design spec
  channelHeader: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: space.lg, paddingTop: 13, paddingBottom: 10,
    borderBottomWidth: 1, borderBottomColor: colors.border,
  },
  channelHeading: {color: colors.textPrimary, fontSize: 20, fontWeight: weight.bold},
  channelHeaderActions: {flexDirection: 'row', alignItems: 'center', gap: space.sm},
  channelNewDmBtn: {
    width: 34, height: 34, borderRadius: 17,
    backgroundColor: colors.surface,
    borderWidth: 1, borderColor: colors.borderLight,
    alignItems: 'center', justifyContent: 'center',
  },
  channelNewDmIcon: {fontSize: 14},
  newChannelBtn: {
    paddingHorizontal: 14, paddingVertical: 7,
    backgroundColor: colors.tagBg,
    borderRadius: radius.pill,
  },
  newChannelText: {color: colors.accent, fontSize: 13, fontWeight: weight.semibold},
  channelSection: {
    paddingHorizontal: space.lg,
    paddingTop: 13,
    paddingBottom: 5,
  },
  channelSectionText: {
    fontSize: 11,
    color: colors.textMuted,
    fontWeight: weight.bold,
    letterSpacing: 0.8,
    textTransform: 'uppercase',
  },
  channelRow: {
    flexDirection: 'row', alignItems: 'center', gap: 12,
    paddingHorizontal: space.lg, paddingVertical: 11,
    borderBottomColor: colors.border, borderBottomWidth: 1,
  },
  channelRowBody: {flex: 1, minWidth: 0},
  channelRowTop: {
    flexDirection: 'row', alignItems: 'center',
    justifyContent: 'space-between', gap: space.sm, marginBottom: 3,
  },
  channelName: {color: colors.textPrimary, fontSize: 16, fontWeight: weight.semibold, flexShrink: 1},
  channelTime: {fontSize: 12, color: colors.textMuted, flexShrink: 0},
  channelAbout: {color: colors.textSecondary, fontSize: 13.5, lineHeight: 19},
  ownerBadge: {
    backgroundColor: colors.accentSoft, borderRadius: radius.pill,
    paddingHorizontal: 7, paddingVertical: 2,
  },
  ownerBadgeText: {fontSize: 10, color: colors.accent, fontWeight: weight.bold, letterSpacing: 0.4, textTransform: 'uppercase'},
  unreadBadge: {
    backgroundColor: colors.accent, borderRadius: radius.pill,
    paddingHorizontal: 7, paddingVertical: 1, flexShrink: 0,
  },
  unreadBadgeText: {color: '#fff', fontSize: 10.5, fontWeight: weight.bold, lineHeight: 16},
  // Channel filter bar (bottom of channels tab)
  channelFilterBar: {
    flexDirection: 'row',
    paddingHorizontal: 10,
    paddingVertical: 9,
    gap: 6,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    backgroundColor: colors.surfaceAlt,
  },
  channelFilterChip: {
    flex: 1,
    paddingVertical: 7,
    borderRadius: radius.pill,
    borderWidth: 1, borderColor: colors.borderLight,
    alignItems: 'center',
  },
  channelFilterChipActive: {backgroundColor: colors.accent, borderColor: colors.accent},
  channelFilterText: {fontSize: 11.5, color: colors.textSecondary, fontWeight: weight.semibold},
  channelFilterTextActive: {color: '#fff'},
  // Legacy — keep for other callers
  groupBadge: {backgroundColor: colors.tagBg, borderRadius: radius.pill, paddingHorizontal: 6, paddingVertical: 2},
  groupBadgeText: {color: colors.accent, fontSize: typeScale.micro, fontWeight: weight.bold},
  groupChevron: {color: colors.textMuted, fontSize: typeScale.subheading},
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

  // Locked-thread closed composer (mirrors the design's "Commenting is closed" bar)
  lockedComposer: {
    borderTopWidth: 1,
    borderTopColor: colors.border,
    paddingHorizontal: space.lg,
    paddingVertical: 13,
  },
  lockedComposerText: {
    color: colors.textMuted,
    fontSize: typeScale.caption,
  },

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
