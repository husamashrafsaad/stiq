/**
 * AppShell — the composition root that renders the right screen for the current app state
 * (PLAN.md §3.3, §3.5). Keeps screen selection in one place; the screens themselves are
 * dumb. State (enrollment, lock, connection, feed) is supplied by App.tsx.
 */
import React from 'react';
import {Modal, Pressable, StyleSheet, Text, View} from 'react-native';
import type {Event} from 'nostr-tools/pure';
import type {ConnectionState} from '../connection';
import type {LockState} from '../lock/autolock';
import type {Feed} from '../feed/feed';
import type {VoteDirection} from '../feed/voting';
import type {CommentNode} from '../feed/thread';
import type {Conversation} from '../dm/conversations';
import type {Channel, ChannelMetadata} from '../channels/channels';
import type {UnlockOutcome} from '../lock/controller';
import type {SendStatus} from '../nostr/outbox';
import {resolveScreen} from './route';
import {OnboardingScreen} from './screens/OnboardingScreen';
import {LockScreen} from './screens/LockScreen';
import {MainScreen} from './screens/MainScreen';
import {NewsstandScreen} from '../newsstand/ui/NewsstandScreen';
import {Doormat} from '../newsstand/ui/Doormat';
import type {Cover as NewsstandCover} from '../newsstand/types';
import type {SecureStorage} from '../keys/keystore';
import type {Session} from '../onboarding/enrollment';
import type {PinnedCommentHistory} from '../feed/pinned';
import type {DraftStoreApi} from '../feed/drafts';
import type {TagPolicy} from '../feed/tagPolicy';
import type {LabelConfig} from '../feed/labels';
import type {PostRules} from '../feed/postRules';
import type {PictureRules} from '../feed/pictureRules';
import type {RankingConfig} from '../feed/sort';
import type {ModScope} from '../moderation/organizerConfig';

export interface AppShellProps {
  enrolled: boolean;
  lock: LockState;
  connection: ConnectionState;
  /** Live Tor bootstrap progress (real percent + summary) for the onboarding connect step. */
  torBootstrap?: import('../tor/types').BootstrapProgress | null;
  /** Restart the Tor cascade under current prefs (onboarding "Try again" on a failed circuit). */
  onRetryTor?: () => void;
  feed: Feed;
  /** Scoped invalidation counters (bug #6) — see MainScreenProps.storeVersions / AppSnapshot.storeVersions. */
  storeVersions?: {channels: number; groups: number; identity: number};
  inbox: Conversation[];
  channels: Channel[];
  /** Hex pubkey of the enrolled user (null before enrollment). */
  currentUserPubkey: string | null;
  isModerator: boolean;
  /** The current user's organizer-granted moderator scopes (empty when not a moderator). */
  modScopes?: readonly ModScope[];
  /** Member reports awaiting moderator review (moderator console). */
  onGetPendingReports?: () => import('../moderation/queue').PendingReport[];
  /** Currently-banned members (moderator console). */
  onGetBannedMembers?: () => import('../moderation/bans').BannedMember[];
  /** Authors under a standing advisory rule — their posts render in the mod log (moderator console). */
  onGetLoggedAuthors?: () => import('../moderation/advisory').LoggedAuthor[];
  /** Lift a ban on a user (moderator console). */
  onModeratorUnban?: (pubkey: string) => void;
  /** Advisory: send an author to the mod log (standing rule); `includePast` also pulls past posts. */
  onModeratorLogAuthor?: (pubkey: string, includePast: boolean) => void;
  /** Advisory: reverse a standing rule — the author's posts return to the feed. */
  onModeratorRestoreAuthor?: (pubkey: string) => void;
  /** Advisory: send a single post/comment to the mod log (reversible). */
  onModeratorLogPost?: (eventId: string, authorPubkey?: string) => void;
  /** Per-action moderator rate-limit pre-check (null = free to act). */
  onCheckModLimit?: (action: string) => string | null;
  /** Per-event optimistic delivery status (sending/failed/rejected). */
  sendStatus: ReadonlyMap<string, SendStatus>;
  /** Per-event relay rejection reason (only rejected ids) — shown next to "failed". */
  sendReasons?: ReadonlyMap<string, string>;
  /** Retry a failed optimistic write. */
  onRetry?: (eventId: string) => void;
  /** Cancel an unsent write (stop retrying + drop the local copy). */
  onCancelSend?: (eventId: string) => void;
  /** Set when a join code QR was scanned via deep link (stiq://join). */
  incomingJoinCode?: string | null;
  onJoinCodeConsumed?: () => void;
  /** Run the automated credential exchange over Tor (App owns the Tor manager). */
  onAutoExchange?: (
    community: import('../onboarding/community').Community,
    inviteCode: string,
  ) => Promise<import('../onboarding/exchange').ExchangeResult>;
  onEnroll?: (
    session: Session,
    pin: string,
    /** Optional panic-wipe PIN. Onboarding leaves this empty; set later in Settings. */
    duressPin: string,
    gradient?: import('../media/gradient').GradientSpec,
    /** Chosen community handle (display name). Stored locally, embedded in authored content. */
    handle?: string,
  ) => Promise<void>;
  /** Whether PIN lock screen is enabled (false → skip straight to feed). */
  pinEnabled?: boolean;
  /** Toggle PIN lock screen on/off. */
  onSetPinEnabled?: (enabled: boolean) => void;
  /** Verify that a PIN string matches the standard slot (returns true/false). */
  onVerifyPin?: (pin: string) => Promise<boolean>;
  /** Export the raw hex secret key for the paper-key backup flow (PIN-gated in the UI). */
  onExportPrivkey?: () => Promise<string>;
  /** Emergency wipe — destroys all local data and resets to fresh-install state. */
  onWipe?: () => void;
  /** Verifies a PIN on the lock screen (standard unlock vs duress wipe). */
  onSubmitPin?: (pin: string) => Promise<UnlockOutcome>;
  /** Called on any user interaction; resets the auto-lock inactivity timer. */
  onUserActivity?: () => void;
  onSubmit: (content: string, tags: string[], title?: string, label?: import('../feed/labels').PostLabel, contentWarning?: string) => void;
  /** No.5: promote a channel post into a feed thread (publishes a feed post + marks the channel message). */
  onPromoteChannelPost?: (message: import('nostr-tools/pure').Event, content: string, tags: string[], title?: string, label?: import('../feed/labels').PostLabel, contentWarning?: string) => void;
  onSendDm: (peer: string, text: string, replyTo?: string) => void;
  onReactDm?: (peer: string, targetRumorId: string, emoji: string) => void;
  onVote: (postId: string, authorPubkey: string, direction: VoteDirection) => void;
  onCreateChannel: (meta: ChannelMetadata) => Promise<string | null> | void;
  onPostToChannel: (channelId: string, content: string) => void;
  /** Author: edit one of your broadcasts in place (position-preserving). */
  onEditChannelMessage?: (channelId: string, originalId: string, content: string) => void;
  /** Owner: edit a channel's metadata (name/about/gradient). */
  onEditChannel?: (channelId: string, meta: ChannelMetadata) => void;
  onDeleteChannel?: (channelId: string) => void;
  /** Owner: pin a broadcast to the channel's PINNED bar (null unpins). */
  onSetChannelPinned?: (channelId: string, messageId: string | null) => void;
  /** Owner: open/close comments & reactions on a channel broadcast message. */
  onSetChannelInteractions?: (messageId: string, perm: import('../channels/interactions').PostInteractions) => void;
  /** React to a channel broadcast message with one of the channel's configured emojis. */
  onReactToChannelMessage?: (messageId: string, messagePubkey: string, emoji: string) => void;
  /** All kind-7 reactions bucketed by the message id they target (for per-broadcast emoji tallies). */
  onGetReactionsByTarget?: () => Map<string, import('nostr-tools/pure').Event[]>;
  /** Read the interaction state of a channel broadcast message. */
  getChannelMessageInteractions?: (channelId: string, messageId: string) => import('../channels/interactions').PostInteractions;
  subscribedChannelIds?: string[];
  onSubscribeChannel?: (channelId: string) => void;
  onUnsubscribeChannel?: (channelId: string) => void;
  onGetThread: (postId: string) => CommentNode[];
  onGetChannelMessages: (channelId: string) => Event[];
  onComment?: (content: string, rootId: string, rootPubkey: string, rootKind: number, parentId: string, parentPubkey: string, parentKind: number) => void;
  onSetPinnedComment?: (postId: string, postAuthorPubkey: string, postKind: number, content: string) => void;
  onGetProfile?: (pubkey: string) => import('../profile/profile').Profile;
  /** Look up a single event by ID for Nostr link preview / reference embed cards. */
  onGetEvent?: (id: string) => import('../ui/NostrLinkPreview').NostrEventSummary | null;
  /** Aggregate reaction score + the viewer's vote for an event (drives the ✦ like on comments). */
  onGetEventScore?: (id: string) => {score: number; myVote: import('../feed/voting').VoteDirection | null};
  /** Thread of kind-1111 comments under a channel broadcast message. */
  onGetChannelThread?: (messageId: string) => import('../feed/thread').CommentNode[];
  /** Post a signed comment on a channel broadcast message. */
  onPostChannelComment?: (messageId: string, messagePubkey: string, messageKind: number, content: string) => void;
  onGetPinnedHistory?: (postId: string, postAuthor: string) => PinnedCommentHistory;
  onGetGuide?: () => {title: string; content: string; updatedAt?: number} | null;
  onGetAnnouncement?: () => {text: string; until?: number} | null;
  onGetModLog?: () => import('../moderation/modlog').ModLogEntry[];
  /** Resolve the original post + thread behind a mod-log entry (for the Log's full-post view). */
  onGetLogPost?: (targetId: string) => {item: import('../feed/feed').FeedItem | null; thread: import('../feed/thread').CommentNode[]};
  onGetPostItem?: (id: string) => import('../feed/feed').FeedItem | null;
  onModeratePost?: (postId: string, authorPubkey: string, action: 'hide' | 'hideUser') => void;
  /** Block / unblock a DM peer LOCALLY (device-only; nothing published to the relay). */
  onBlockUser?: (pubkey: string) => void;
  onUnblockUser?: (pubkey: string) => void;
  isUserBlocked?: (pubkey: string) => boolean;
  onChannelOwnerHide?: (targetId: string, authorPubkey?: string) => void;
  onModerationRestore?: (
    targetId: string,
    targetType: import('../moderation/modlog').ModTargetType,
    authorPubkey?: string,
  ) => void;
  /** Moderator: lock/unlock a thread (no new comments while locked). */
  onModeratorLock?: (postId: string, authorPubkey: string, lock: boolean) => void;
  /** Moderator: re-tag a post's type label. */
  onModeratorRetag?: (postId: string, authorPubkey: string, label: import('../feed/labels').PostLabel) => void;
  /** Moderator: pin/unpin a post to the top of the feed. */
  onModeratorPin?: (postId: string, authorPubkey: string, pin: boolean) => void;
  /** Persistent draft store for the composer (autosave + resume). */
  draftStore?: DraftStoreApi;
  /** Save the viewer's (relay-blind) display name. */
  onSetDisplayName?: (name: string) => void;
  /** Set or change the viewer's identity gradient. */
  onSetGradient?: (spec: import('../media/gradient').GradientSpec) => void;
  /** Load the list of enrolled communities for the Settings switcher. */
  onLoadCommunities?: () => Promise<{list: import('../communities/communityStore').EnrolledCommunity[]; activeId: string | null}>;
  /** Switch the active community (updates the relay the app connects to). */
  onSwitchCommunity?: (id: string) => void;
  /** Leave a community — wipes its identity + cached data on-device (irreversible). */
  onRemoveCommunity?: (id: string) => void;
  /** Start onboarding in ADD mode to join ANOTHER community (additive; keeps existing ones). */
  onJoinAnotherCommunity?: () => void;
  /** Load the multi-identity key ring for the Settings identity switcher. */
  onLoadKeySlots?: () => Promise<{slots: import('../keys/keyRing').KeySlot[]; activeId: string | null}>;
  /** Switch the active identity by key-ring slot id. */
  onSwitchIdentity?: (slotId: string) => void;
  /** Leave a single identity (key-ring slot) — wipes that identity; drops the community only when
   *  it was the last identity in it. */
  onRemoveIdentity?: (slotId: string) => void;
  /** Start onboarding to add a new identity. */
  onAddIdentity?: () => void;
  /** True while the "Join another community" flow runs onboarding over the live app. */
  addCommunityMode?: boolean;
  /** Dismiss the add-community onboarding overlay (called on cancel or after a successful join). */
  onExitAddCommunity?: () => void;
  /** Read the user's configured Blossom upload endpoint ('' = uploads disabled). */
  onGetBlossomEndpoint?: () => string;
  /** Persist a new Blossom upload endpoint. */
  onSetBlossomEndpoint?: (url: string) => void;
  /** Read the user's preferred external browser launch id ('' = none chosen). */
  onGetPreferredBrowser?: () => string;
  /** Persist the preferred external browser (package/scheme id; '' clears it). */
  onSetPreferredBrowser?: (id: string) => void;
  /** List installed browsers (for the Settings picker). */
  onListBrowsers?: () => Promise<import('../browser/browserData').InstalledBrowser[]>;
  /** Clear the rendered-media cache (decoded pictures + Tor-fetched images). */
  onClearMediaCache?: () => void;
  /** Quick action: clear cached feed events older than the default window. */
  onClearEventCache?: () => void;
  /** Preview count of cached deletable events older than `olderThanSeconds` (all ages when omitted). */
  onCountCachedEvents?: (olderThanSeconds?: number) => number;
  /** Fine-grained delete: purge the selected type(s) of cached data within the chosen date range. */
  onDeleteCachedData?: (opts: {media: boolean; events: boolean; olderThanSeconds?: number}) => void;
  /** Read the user's Tor connection preferences (mode + advanced). */
  onGetConnectionPrefs?: () => import('../tor/torSettings').TorConnectionPrefs;
  /** Persist new Tor connection prefs AND reconnect under them. */
  onApplyConnectionPrefs?: (prefs: import('../tor/torSettings').TorConnectionPrefs) => void;
  /** Active community's tag policy (organizer-defined). */
  tagPolicy?: TagPolicy;
  /** Organizer-defined post labels. */
  labels?: LabelConfig;
  /** Organizer-defined per-post-type rules. */
  postRules?: PostRules;
  /** Organizer-tuned Rising ranking parameters. */
  ranking?: RankingConfig;
  /** Whether the organizer allows NIP-A0 voice messages. */
  allowVoice?: boolean;
  /** Organizer picture limits (allow / caps / per-period allowance). */
  pictureRules?: PictureRules;
  /** Picture token bytes the member has spent this period. */
  picturesSpentBytes?: number;
  /** Post IDs bookmarked by the current user. */
  bookmarkedPostIds?: readonly string[];
  /** Post ids a moderator has locked (composer closed). */
  lockedPostIds?: readonly string[];
  /** Post ids a moderator has pinned to the top of the feed. */
  pinnedPostIds?: readonly string[];
  /** Toggle bookmark state for a post. */
  onToggleBookmark?: (postId: string) => void;
  /** Report a post to the organizers. */
  onReportPost?: (postId: string, authorPubkey: string) => void;
  /** Mute an author locally (device-only; filters their content, publishes nothing). */
  onMuteAuthor?: (authorPubkey: string) => void;
  /** Spend a read-token to unlock a locked post's content epoch (C7 read meter; ships dark). */
  onUnlockContent?: (epoch: number) => void;
  /** Pull-to-refresh: re-run the NIP-77 feed reconciliation against the relay. */
  onRefreshFeed?: () => Promise<void>;
  /** Scroll-back pagination (bug #3): stream in older feed history from the relay. */
  onLoadOlderFeed?: (until: number) => void;
  /** Scroll-back pagination for an open channel. */
  onLoadOlderChannelPage?: (channelId: string, until: number) => void;
  /** Scroll-back pagination for an open group. */
  onLoadOlderGroupPage?: (groupId: string, until: number) => void;

  // ── NIP-29 managed groups ──
  groups?: import('../channels/groups').GroupSummary[];
  relaySupportsNip29?: boolean;
  onCreateGroup?: (meta: ChannelMetadata, closed?: boolean, isPrivate?: boolean, broadcast?: boolean) => Promise<string | null> | void;
  onJoinGroup?: (groupId: string) => void;
  onLeaveGroup?: (groupId: string) => void;
  onKickGroupMember?: (groupId: string, pubkey: string) => void;
  onAddGroupMember?: (groupId: string, pubkey: string, asAdmin: boolean) => void;
  onEditGroup?: (groupId: string, meta: import('../channels/groups').GroupMeta) => void;
  onGetSpaceSettings?: (
    spaceId: string,
    kind: 'channel' | 'group',
  ) => {settings: import('../channels/spaceRules').SpaceSettings; at: number} | null;
  onSetSpaceSettings?: (spaceId: string, settings: import('../channels/spaceRules').SpaceSettings) => void;
  onApproveJoin?: (groupId: string, pubkey: string) => void;
  onDenyJoin?: (groupId: string, pubkey: string) => void;
  onDeleteGroup?: (groupId: string) => void;
  onTransferGroupOwner?: (groupId: string, pubkey: string) => void;
  /** Admin: open/close comments & reactions on a broadcast-group post. */
  onSetGroupInteractions?: (groupId: string, messageId: string, perm: import('../channels/interactions').PostInteractions) => void;
  /** React to a private/broadcast-channel post with a specific emoji. */
  onReactToGroupMessage?: (groupId: string, messageId: string, messagePubkey: string, emoji?: string) => void;
  /** Read the interaction state of a broadcast-group post. */
  getGroupPostInteractions?: (groupId: string, messageId: string) => import('../channels/interactions').PostInteractions;
  onPostToGroup?: (groupId: string, content: string, replyTo?: string) => void;
  /** Admin action: invite a specific user to a private group (DMs them the join link). */
  onInviteToGroup?: (groupId: string, pubkey: string) => void;
  /** Author edit of one of your private/broadcast-channel posts. */
  onEditGroupMessage?: (groupId: string, messageId: string, content: string) => void;
  onReplyToGroup?: (groupId: string, parentId: string, content: string) => void;
  onGetGroupState?: (groupId: string) => import('../channels/groups').GroupState | null;
  onGetGroupMembers?: (groupId: string) => string[];
  onGetGroupAdmins?: (groupId: string) => string[];
  onGetGroupPending?: (groupId: string) => string[];
  onGetGroupMessages?: (groupId: string) => Event[];
  onGetGroupReplies?: (groupId: string) => Map<string, Event[]>;
  onOpenGroup?: (groupId: string) => void;
  onCloseGroup?: (groupId: string) => void;

  // ── Notifications (bell + live-derived center + tap-to-navigate) ──
  /** Pending post-tap navigation target from a notification (foreground/background tap or
   *  cold-start getInitialNotification, replayed after runtime hydration). Consumed once by
   *  MainScreen, then cleared via onPendingNavHandled — mirrors incomingJoinCode/onJoinCodeConsumed. */
  pendingNav?: import('../notifications/notifications').NavTarget | null;
  onPendingNavHandled?: () => void;
  /** Whether the notification bell should show its unread dot. */
  notifUnread?: boolean;
  /** Snapshot of the live-derived notification list, taken when the notification center opens. */
  onGetNotifications?: () => import('../notifications/notifications').NotifItem[];
  /** Current notification preferences (dm/channel/post-type/reply/hide-names toggles). */
  onGetNotificationPrefs?: () => import('../notifications/prefs').NotificationPrefs;
  /** Persist new notification preferences. */
  onSetNotificationPrefs?: (next: import('../notifications/prefs').NotificationPrefs) => void;
  /** Mark the live-derived notification list seen up to now — clears the bell's unread dot. */
  onNotificationsOpened?: () => void;

  // ── Newsstand (NEWSSTAND_ARCHITECTURE.md §6) ──
  /** Reader-only boot: an un-enrolled user browsing the newsstand with no community/keys. */
  readerOnly?: boolean;
  /** Newsstand Mode: an enrolled user booting into the newsstand instead of the feed. */
  nsMode?: boolean;
  /** Hardware-backed secure storage for the (encrypted, community-independent) newsstand store. */
  newsstandStorage?: SecureStorage;
  /** Whether the user belongs to a community (drives welcome copy / exit-to-feed). */
  newsstandJoined?: boolean;
  /** From the newsstand welcome: start the community-join flow. */
  onRegisterFromNewsstand?: () => void;
  /** From Newsstand Mode: leave the newsstand back to the community feed. */
  onExitNewsstandToFeed?: () => void;
  /** From the onboarding welcome: enter reader-only mode (browse the newsstand, no community). */
  onBrowseNewsstand?: () => void;
  /** Enrolled feed users: open the newsstand transiently (the floating seal). */
  onOpenNewsstand?: () => void;
  /** Count of pending letters for the feed seal badge / doormat count (0 hides the seal badge). */
  newsstandPendingCount?: number;
  /** Whether the stand has been visited — before it, the feed shows the doormat instead of the seal. */
  newsstandVisited?: boolean;
  /** Up to 3 newest pending covers for the doormat's fanned mini-covers. */
  newsstandTopCovers?: NewsstandCover[];
  /** Device-local hour for the doormat's time-aware title. */
  newsstandHour?: number;
  /** Live Newsstand-Mode toggle from Archive settings (OFF → feed, ON → stay). */
  onNewsstandNsModeChange?: (on: boolean) => void;
}

export function AppShell(props: AppShellProps): React.JSX.Element {
  const screen = resolveScreen({
    enrolled: props.enrolled,
    lock: props.lock,
    pinEnabled: props.pinEnabled,
    readerOnly: props.readerOnly,
    nsMode: props.nsMode,
  });

  // The active screen. Rendered inside a fragment so the connecting overlay can float above it
  // (and above onboarding/lock) — it auto-dismisses on connect, so a normal session is unaffected.
  const renderScreen = (): React.JSX.Element | null => {
    switch (screen) {
      case 'onboarding':
        return (
          <OnboardingScreen
            connection={props.connection}
            torBootstrap={props.torBootstrap}
            onRetryTor={props.onRetryTor}
            onEnroll={props.onEnroll}
            onAutoExchange={props.onAutoExchange}
            incomingJoinCode={props.incomingJoinCode}
            onJoinCodeConsumed={props.onJoinCodeConsumed}
            onGetConnectionPrefs={props.onGetConnectionPrefs}
            onApplyConnectionPrefs={props.onApplyConnectionPrefs}
            onBrowseNewsstand={props.newsstandStorage ? props.onBrowseNewsstand : undefined}
          />
        );
      case 'lock':
        return <LockScreen onSubmitPin={props.onSubmitPin} />;
      case 'feed':
        return (
        <MainScreen
          feed={props.feed}
          storeVersions={props.storeVersions}
          inbox={props.inbox}
          channels={props.channels}
          currentUserPubkey={props.currentUserPubkey}
          isModerator={props.isModerator}
          modScopes={props.modScopes}
          onGetPendingReports={props.onGetPendingReports}
          onGetBannedMembers={props.onGetBannedMembers}
          onGetLoggedAuthors={props.onGetLoggedAuthors}
          onModeratorUnban={props.onModeratorUnban}
          onModeratorLogAuthor={props.onModeratorLogAuthor}
          onModeratorRestoreAuthor={props.onModeratorRestoreAuthor}
          onModeratorLogPost={props.onModeratorLogPost}
          onCheckModLimit={props.onCheckModLimit}
          sendStatus={props.sendStatus}
          sendReasons={props.sendReasons}
          connection={props.connection}
          torBootstrap={props.torBootstrap}
          onUserActivity={props.onUserActivity}
          onRetry={props.onRetry}
          onCancelSend={props.onCancelSend}
          onSubmit={props.onSubmit}
          onPromoteChannelPost={props.onPromoteChannelPost}
          onSendDm={props.onSendDm}
          onReactDm={props.onReactDm}
          onVote={props.onVote}
          onCreateChannel={props.onCreateChannel}
          subscribedChannelIds={props.subscribedChannelIds}
          onSubscribeChannel={props.onSubscribeChannel}
          onUnsubscribeChannel={props.onUnsubscribeChannel}
          onPostToChannel={props.onPostToChannel}
          onEditChannelMessage={props.onEditChannelMessage}
          onEditChannel={props.onEditChannel}
          onDeleteChannel={props.onDeleteChannel}
          onSetChannelPinned={props.onSetChannelPinned}
          onSetChannelInteractions={props.onSetChannelInteractions}
          onReactToChannelMessage={props.onReactToChannelMessage}
          onGetReactionsByTarget={props.onGetReactionsByTarget}
          getChannelMessageInteractions={props.getChannelMessageInteractions}
          onGetThread={props.onGetThread}
          onGetChannelMessages={props.onGetChannelMessages}
          onComment={props.onComment}
          onSetPinnedComment={props.onSetPinnedComment}
          onGetProfile={props.onGetProfile}
          onGetPinnedHistory={props.onGetPinnedHistory}
          onGetGuide={props.onGetGuide}
          onGetAnnouncement={props.onGetAnnouncement}
          onGetModLog={props.onGetModLog}
          onGetLogPost={props.onGetLogPost}
          onGetPostItem={props.onGetPostItem}
          onModeratePost={props.onModeratePost}
          onBlockUser={props.onBlockUser}
          onUnblockUser={props.onUnblockUser}
          isUserBlocked={props.isUserBlocked}
          onChannelOwnerHide={props.onChannelOwnerHide}
          onModerationRestore={props.onModerationRestore}
          onModeratorLock={props.onModeratorLock}
          onModeratorRetag={props.onModeratorRetag}
          onModeratorPin={props.onModeratorPin}
          draftStore={props.draftStore}
          onSetDisplayName={props.onSetDisplayName}
          onSetGradient={props.onSetGradient}
          pinEnabled={props.pinEnabled}
          onSetPinEnabled={props.onSetPinEnabled}
          onVerifyPin={props.onVerifyPin}
          onExportPrivkey={props.onExportPrivkey}
          onWipe={props.onWipe}
          onGetEvent={props.onGetEvent}
          onGetEventScore={props.onGetEventScore}
          onGetChannelThread={props.onGetChannelThread}
          onPostChannelComment={props.onPostChannelComment}
          onLoadCommunities={props.onLoadCommunities}
          onSwitchCommunity={props.onSwitchCommunity}
          onRemoveCommunity={props.onRemoveCommunity}
          onJoinAnotherCommunity={props.onJoinAnotherCommunity}
          onLoadKeySlots={props.onLoadKeySlots}
          onSwitchIdentity={props.onSwitchIdentity}
          onRemoveIdentity={props.onRemoveIdentity}
          onAddIdentity={props.onAddIdentity}
          onGetBlossomEndpoint={props.onGetBlossomEndpoint}
          onSetBlossomEndpoint={props.onSetBlossomEndpoint}
          onGetPreferredBrowser={props.onGetPreferredBrowser}
          onSetPreferredBrowser={props.onSetPreferredBrowser}
          onListBrowsers={props.onListBrowsers}
          onClearMediaCache={props.onClearMediaCache}
          onClearEventCache={props.onClearEventCache}
          onCountCachedEvents={props.onCountCachedEvents}
          onDeleteCachedData={props.onDeleteCachedData}
          onGetConnectionPrefs={props.onGetConnectionPrefs}
          onApplyConnectionPrefs={props.onApplyConnectionPrefs}
          tagPolicy={props.tagPolicy}
          labels={props.labels}
          postRules={props.postRules}
          ranking={props.ranking}
          allowVoice={props.allowVoice}
          pictureRules={props.pictureRules}
          picturesSpentBytes={props.picturesSpentBytes}
          bookmarkedPostIds={props.bookmarkedPostIds}
          lockedPostIds={props.lockedPostIds}
          pinnedPostIds={props.pinnedPostIds}
          onToggleBookmark={props.onToggleBookmark}
          onReportPost={props.onReportPost}
          onMuteAuthor={props.onMuteAuthor}
          onUnlockContent={props.onUnlockContent}
          onRefreshFeed={props.onRefreshFeed}
          onLoadOlderFeed={props.onLoadOlderFeed}
          onLoadOlderChannelPage={props.onLoadOlderChannelPage}
          onLoadOlderGroupPage={props.onLoadOlderGroupPage}
          groups={props.groups}
          relaySupportsNip29={props.relaySupportsNip29}
          onCreateGroup={props.onCreateGroup}
          onJoinGroup={props.onJoinGroup}
          onLeaveGroup={props.onLeaveGroup}
          onKickGroupMember={props.onKickGroupMember}
          onAddGroupMember={props.onAddGroupMember}
          onEditGroup={props.onEditGroup}
          onGetSpaceSettings={props.onGetSpaceSettings}
          onSetSpaceSettings={props.onSetSpaceSettings}
          onApproveJoin={props.onApproveJoin}
          onDenyJoin={props.onDenyJoin}
          onDeleteGroup={props.onDeleteGroup}
          onTransferGroupOwner={props.onTransferGroupOwner}
          onSetGroupInteractions={props.onSetGroupInteractions}
          onReactToGroupMessage={props.onReactToGroupMessage}
          getGroupPostInteractions={props.getGroupPostInteractions}
          onPostToGroup={props.onPostToGroup}
          onInviteToGroup={props.onInviteToGroup}
          onEditGroupMessage={props.onEditGroupMessage}
          onReplyToGroup={props.onReplyToGroup}
          onGetGroupState={props.onGetGroupState}
          onGetGroupMembers={props.onGetGroupMembers}
          onGetGroupAdmins={props.onGetGroupAdmins}
          onGetGroupPending={props.onGetGroupPending}
          onGetGroupMessages={props.onGetGroupMessages}
          onGetGroupReplies={props.onGetGroupReplies}
          onOpenGroup={props.onOpenGroup}
          onCloseGroup={props.onCloseGroup}
          pendingNav={props.pendingNav}
          onPendingNavHandled={props.onPendingNavHandled}
          notifUnread={props.notifUnread}
          onGetNotifications={props.onGetNotifications}
          onGetNotificationPrefs={props.onGetNotificationPrefs}
          onSetNotificationPrefs={props.onSetNotificationPrefs}
          onNotificationsOpened={props.onNotificationsOpened}
        />
        );
      case 'newsstand':
        return props.newsstandStorage ? (
          <NewsstandScreen
            storage={props.newsstandStorage}
            joined={props.newsstandJoined ?? props.enrolled}
            onRegisterCommunity={props.onRegisterFromNewsstand}
            onExitToFeed={props.onExitNewsstandToFeed}
            onNsModeChange={props.onNewsstandNsModeChange}
          />
        ) : null;
      default:
        return null;
    }
  };

  // The active screen is rendered directly. Connection status is shown NON-BLOCKING by each
  // screen itself (onboarding's StatusRow/ConnectingStep; the feed's tappable offline banner), so
  // the user can browse the cached feed while Tor connects in the background.
  //
  // "Join another community" runs onboarding in ADD mode as a full-screen overlay ABOVE the live
  // feed (the user is already enrolled, so the normal enrolled→feed route can't reach onboarding).
  // On finish (or cancel) it dismisses via onExitAddCommunity; a successful join has already
  // switched the runtime to the new community, so the feed underneath is already the new one.
  return (
    <>
      {renderScreen()}
      {/* Newsstand seal (NEWSSTAND_ARCHITECTURE.md §6): a floating entry to the newsstand for enrolled
          feed users. An overlay sibling of the feed (never inside MainScreen), so it's purely
          additive. Hidden unless a newsstand store + handler are wired. */}
      {screen === 'feed' &&
        !!props.onOpenNewsstand &&
        !!props.newsstandStorage &&
        // First visit with pending letters → the doormat card; every visit after → the seal.
        (!props.newsstandVisited && (props.newsstandPendingCount ?? 0) > 0 ? (
          <Doormat
            covers={props.newsstandTopCovers ?? []}
            count={props.newsstandPendingCount ?? 0}
            hour={props.newsstandHour ?? 12}
            onPress={props.onOpenNewsstand}
          />
        ) : (
          <Pressable
            style={sealStyles.seal}
            onPress={props.onOpenNewsstand}
            accessibilityRole="button"
            accessibilityLabel="Open the newsstand">
            <Text style={sealStyles.sealGlyph}>📰</Text>
            {!!props.newsstandPendingCount && props.newsstandPendingCount > 0 && (
              <View style={sealStyles.badge}>
                <Text style={sealStyles.badgeText}>{props.newsstandPendingCount}</Text>
              </View>
            )}
          </Pressable>
        ))}
      {/* Presented in a full-screen Modal so it covers the feed edge-to-edge; rendered as a bare
          fragment sibling it would share the flex column with MainScreen and get squeezed. */}
      <Modal
        visible={!!props.addCommunityMode}
        animationType="slide"
        onRequestClose={props.onExitAddCommunity}
        presentationStyle="fullScreen">
        <OnboardingScreen
          mode="add"
          onDone={props.onExitAddCommunity}
          connection={props.connection}
          torBootstrap={props.torBootstrap}
          onRetryTor={props.onRetryTor}
          onEnroll={props.onEnroll}
          onAutoExchange={props.onAutoExchange}
          incomingJoinCode={props.incomingJoinCode}
          onJoinCodeConsumed={props.onJoinCodeConsumed}
          onGetConnectionPrefs={props.onGetConnectionPrefs}
          onApplyConnectionPrefs={props.onApplyConnectionPrefs}
        />
      </Modal>
    </>
  );
}

const sealStyles = StyleSheet.create({
  seal: {
    position: 'absolute',
    right: 14,
    bottom: 96,
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: 'rgba(28,28,30,0.94)',
    borderWidth: 1,
    borderColor: 'rgba(79,142,236,0.5)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  sealGlyph: {fontSize: 20},
  badge: {
    position: 'absolute',
    top: -4,
    right: -4,
    minWidth: 18,
    height: 18,
    paddingHorizontal: 4,
    borderRadius: 9,
    backgroundColor: '#4f8eec',
    borderWidth: 2,
    borderColor: '#111111',
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: {color: '#fff', fontSize: 10, fontWeight: '700'},
});
