/**
 * GroupView — NIP-29 relay-managed group screen.
 *
 * Full membership + moderation: join/leave, kick, promote/demote, add member, edit metadata
 * (incl. private/closed), approve/deny pending join requests, owner delete + ownership transfer.
 * Chat is rich (timestamps + Markdown via RichText) and supports threaded replies (kind 12).
 * All authority is relay-enforced; this UI is a thin reflection of relay-enforced state.
 */
import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  Alert,
  FlatList,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import Clipboard from '@react-native-clipboard/clipboard';
import {buildInviteLink} from '../invite';
import type {Event} from 'nostr-tools/pure';
import * as nip19 from 'nostr-tools/nip19';
import type {GroupMeta} from '../groups';
import type {PostInteractions} from '../interactions';
import type {SendStatus} from '../../nostr/outbox';
import type {GradientSpec} from '../../media/gradient';
import {colors, space, radius, type as typeScale, weight} from '../../ui/theme';
import {GradientAvatar, type AvatarShape} from '../../ui/GradientAvatar';
import {JumpButton} from '../../ui/JumpButton';
import {useReturnToLatest} from '../../ui/useReturnToLatest';
import {Icon} from '../../ui/icons';
import {isSourceMuted, toggleMute} from '../../notifications/notifications';
import {SpaceHeader, SpaceBackButton, StatusPill, ChatBubble, ChannelComposer, QuotedReply, SwipeToReply, npubFor, shortNpub, referencedLabel} from './primitives';
import {shortenNpub} from '../../util/npub';
import type {Contact} from './NewMessageScreen';
import {BroadcastCard} from './BroadcastCard';
import {ChannelEditorModal, type ChannelEditorEmbed} from './ChannelEditorModal';
import {EditChannelModal} from './EditChannelModal';
import {DEFAULT_SPACE_REACTIONS} from '../spaceRules';
import {ensureSavedEmbedsLoaded, listSavedEmbeds, saveEmbed, removeEmbed, nostrLinkForEvent, savedEmbedUri, spaceEmbedLabel, type SavedEmbed} from '../savedEmbeds';

/** Stable fallback reaction set (shared default palette) — a module constant so it never changes
 * identity across renders (keeps the reaction-tally useMemo dependencies stable). */
const DEFAULT_REACTIONS_FALLBACK: string[] = [...DEFAULT_SPACE_REACTIONS];
/** Stable empty tally array (mirrors ChannelView) so a message with no reactions doesn't hand
 * MessageItem a fresh `[]` every render — that would defeat its React.memo below. */
const EMPTY_TALLIES: EmojiTally[] = [];
import {promotedFeedId} from '../promote';
import {groupReplyParentId} from '../groups';
import {tallyEmojiReactions, tallyAllReactions, type EmojiTally} from '../reactions';
import {ReactionBar} from './ReactionPicker';
import {decodeNameHeader} from '../../profile/displayName';
import type {CommentNode} from '../../feed/thread';
import {type NostrEventSummary} from '../../ui/NostrLinkPreview';
import {VoiceComposer} from '../../feed/components/VoiceComposer';
import {encodeInlineVoice} from '../../feed/voice';
import {inlineMediaSummary} from '../../feed/inlineMedia';
import {PictureComposer} from '../../feed/components/PictureComposer';
import {extractInlinePictures} from '../../feed/picture';
import {DEFAULT_PICTURE_RULES, type PictureRules} from '../../feed/pictureRules';
import type {DraftStoreApi, DraftLocation} from '../../feed/drafts';
import {useInProgressDraft} from '../../feed/useInProgressDraft';

export interface GroupViewProps {
  groupId: string;
  name: string;
  about?: string;
  closed?: boolean;
  isPrivate?: boolean;
  /** Identity gradient for this group (from its relay metadata); falls back to a seeded one. */
  gradient?: GradientSpec;
  /** Whether this group is a broadcast channel (only admins post top-level; others are audience). */
  broadcast?: boolean;
  /** Admin-configured reaction emojis for this group's posts (from its parsed GroupMeta). When
   * omitted/empty the view falls back to {@link GROUP_REACTION_EMOJIS}. */
  reactions?: string[];
  members: string[];
  admins: string[];
  pending?: string[];
  messages: Event[]; // kind-9 group chat, oldest first
  repliesByParent?: Map<string, Event[]>; // kind-12 replies keyed by parent message id
  currentUserPubkey?: string;
  isMember: boolean;
  isAdmin: boolean;
  isOwner?: boolean;
  onJoin: () => void;
  onLeave: () => void;
  onKick: (pubkey: string) => void;
  onAddMember?: (pubkey: string, asAdmin: boolean) => void;
  /** Admin action: invite a specific user (private channels) — DMs them the join link to accept. */
  onInviteMember?: (pubkey: string) => void;
  onEditGroup?: (meta: GroupMeta) => void;
  /** Admin-pinned message id for this space (from the shared space-settings doc). */
  pinnedMessageId?: string;
  /** Admin action: pin/unpin a broadcast post (null = unpin). Parity with channels. */
  onSetPinned?: (messageId: string | null) => void;
  /** Admin: persist the reaction set to the space-settings doc (PRIVATE CHANNEL only — the relay
   * drops reactions from NIP-29 metadata, so channels ride the client doc; groups use ⋯ any-emoji). */
  onSaveReactions?: (reactions: string[]) => void;
  onApprove?: (pubkey: string) => void;
  onDeny?: (pubkey: string) => void;
  onDelete?: () => void;
  onTransfer?: (pubkey: string) => void;
  /** Send a group chat message; `replyTo` quotes a parent message (swipe-to-reply). */
  onPostChat: (text: string, replyTo?: string) => void;
  onReply?: (parentId: string, text: string) => void;
  /** Optimistic send status for broadcast/private-channel posts (parity with ChannelView). */
  sendStatus?: ReadonlyMap<string, SendStatus>;
  /** Relay's rejection reason per message id (shown as muted subtext under "failed"). */
  sendReasons?: ReadonlyMap<string, string>;
  onRetry?: (eventId: string) => void;
  onCancel?: (eventId: string) => void;
  /** Open a member's profile (tapping a member in the info sheet). */
  onOpenMember?: (pubkey: string) => void;
  /** Resolve a member's display name (else a shortened npub is shown). */
  onGetDisplayName?: (pubkey: string) => string | undefined;
  /** Per-post interaction state for a broadcast-channel admin post (comments/reactions open?). */
  getMessageInteractions?: (messageId: string) => PostInteractions;
  /** Admin-only: open/close comments+reactions on a broadcast-channel post. */
  onSetMessageInteractions?: (messageId: string, perm: PostInteractions) => void;
  /** React to a broadcast-channel post (allowed when reactions are open, or for admins). */
  onReactToMessage?: (messageId: string, messagePubkey: string) => void;
  // ── private/broadcast channel parity (cards identical to public channels) ──
  /** Comment thread (kind-1111) under a channel post, keyed by message id. */
  onGetChannelThread?: (messageId: string) => CommentNode[];
  /** Post a comment (kind-1111) on a channel post. */
  onPostChannelComment?: (messageId: string, messagePubkey: string, messageKind: number, content: string) => void;
  /** All kind-7 reactions bucketed by target id (for emoji-chip tallies). */
  onGetReactionsByTarget?: () => ReadonlyMap<string, import('nostr-tools/pure').Event[]>;
  /** Reaction emoji set for channel posts (defaults to a standard set when omitted). */
  reactionEmojis?: string[];
  /** React to a channel post with a specific emoji. */
  onReactWithEmoji?: (messageId: string, messagePubkey: string, emoji: string) => void;
  /** Resolve an author's identity gradient (card + comment authors). */
  getAuthorGradient?: (pubkey: string) => GradientSpec | undefined;
  /** Author edit of one of your channel posts (position-preserving). */
  onEditGroupMessage?: (messageId: string, content: string) => void;
  /** Author (No.5): promote a private/broadcast post into a feed thread ("enable replies"). */
  onEnableReplies?: (message: Event) => void;
  /** Open the feed thread a promoted post points to. */
  onOpenPromoted?: (feedId: string) => void;
  /** No.3: reply count of a promoted post's feed thread (mirrored on the promoted card). */
  getFeedReplyCount?: (feedId: string) => number;
  /** Organizer allows voice — shows the 🎙️ in the composer to embed a clip inline (No.9). */
  allowVoice?: boolean;
  /** Organizer picture limits — gates the "Add picture" option + enforces size/allowance in the UI. */
  pictureRules?: PictureRules;
  /** Picture token bytes the member has already spent this period (for the allowance gate). */
  picturesSpentBytes?: number;
  /** Resolve a referenced nostr: event for inline REFERENCED cards. */
  onLookupEvent?: (id: string) => NostrEventSummary | null;
  /** Tap a REFERENCED card → open that event. */
  onOpenRef?: (id: string) => void;
  /** Tap a `stiq://channel/<id>` invite card in a message body → run the in-app accept-invite flow. */
  onOpenInviteLink?: (url: string) => void;
  /** Resolve the phone book (contacts) for the "add member" ✏️ picker; omit to hide the picker. */
  onGetPhonebook?: () => Contact[];
  /** Persists the in-progress message so an unsent draft is restored on reopen (No.7). */
  draftStore?: DraftStoreApi;
  /** Scroll-back pagination: fetch older messages (fires near the top/oldest end of the list). */
  onLoadOlder?: () => void;
  onBack: () => void;
}

function short(pubkey: string): string {
  return shortenNpub(pubkey, {lead: 8, tail: 4});
}

// ── Add-member modal ────────────────────────────────────────────────────────────────────────
function AddMemberModal({
  visible,
  onClose,
  onAdd,
  onGetPhonebook,
  existingMembers,
}: {
  visible: boolean;
  onClose: () => void;
  onAdd: (pubkey: string, asAdmin: boolean) => void;
  /** Resolve the phone book (contacts) for the pick-from-contacts picker; omit to hide the ✏️ button. */
  onGetPhonebook?: () => Contact[];
  /** Pubkeys already in the group — excluded from the picker (you're already excluded by the source). */
  existingMembers?: string[];
}): React.JSX.Element {
  const [pubkey, setPubkey] = useState('');
  const [asAdmin, setAsAdmin] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const submit = (): void => {
    const raw = pubkey.trim();
    if (!raw) return;
    let hex: string | null = null;
    try {
      if (raw.startsWith('npub1')) { const d = nip19.decode(raw); if (d.type === 'npub') hex = d.data; }
      else if (/^[0-9a-f]{64}$/i.test(raw)) hex = raw.toLowerCase();
    } catch { /* invalid encoding */ }
    if (!hex) { Alert.alert('Enter a valid npub'); return; }
    onAdd(hex, asAdmin);
    setPubkey('');
    setAsAdmin(false);
    onClose();
  };
  return (
    <>
      <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
        <Pressable style={s.overlay} onPress={onClose}>
          <Pressable style={s.sheet} onPress={e => e.stopPropagation()}>
            <Text style={s.sheetTitle}>Add member</Text>
            {/* npub field + optional ✏️ "pick from contacts" button (right end). Manual paste is
                unchanged — the picker only fills this field; the user still confirms with Add. */}
            <View style={s.sheetInputRow}>
              <TextInput
                style={[s.sheetInput, s.sheetInputFlex]}
                value={pubkey}
                onChangeText={setPubkey}
                placeholder="Hex pubkey or npub…"
                placeholderTextColor={colors.textMuted}
                autoCapitalize="none"
                autoCorrect={false}
              />
              {onGetPhonebook && (
                <Pressable
                  style={s.pickBtn}
                  onPress={() => setPickerOpen(true)}
                  hitSlop={8}
                  accessibilityLabel="pick-contact">
                  <Icon name="✏️" size={18} />
                </Pressable>
              )}
            </View>
            <View style={s.switchRow}>
              <Text style={s.switchLabel}>Promote to admin</Text>
              <Switch value={asAdmin} onValueChange={setAsAdmin} />
            </View>
            <View style={s.sheetBtns}>
              <Pressable style={s.sheetCancel} onPress={onClose}>
                <Text style={s.sheetCancelText}>Cancel</Text>
              </Pressable>
              <Pressable style={s.sheetConfirm} onPress={submit}>
                <Text style={s.sheetConfirmText}>Add</Text>
              </Pressable>
            </View>
          </Pressable>
        </Pressable>
      </Modal>
      {onGetPhonebook && (
        <ContactPickerSheet
          visible={pickerOpen}
          onClose={() => setPickerOpen(false)}
          onGetPhonebook={onGetPhonebook}
          existingMembers={existingMembers}
          onPick={hex => { setPubkey(hex); setPickerOpen(false); }}
        />
      )}
    </>
  );
}

// ── Contact picker (phone book) — opened from AddMemberModal's ✏️ button ───────────────────────
// Reuses the modal/sheet chrome + the GradientAvatar/name/short-npub row idiom from
// NewMessageScreen. Selecting a contact FILLS the npub field (64-char lowercase hex) and closes —
// it never auto-adds; the user confirms with the existing Add button + admin toggle.
function ContactPickerSheet({
  visible,
  onClose,
  onGetPhonebook,
  existingMembers,
  onPick,
}: {
  visible: boolean;
  onClose: () => void;
  onGetPhonebook: () => Contact[];
  existingMembers?: string[];
  onPick: (hex: string) => void;
}): React.JSX.Element {
  const [query, setQuery] = useState('');
  const [contacts, setContacts] = useState<Contact[]>([]);
  // Load the phone book ONLY when the picker actually opens (on-demand — never on every render).
  // Contacts already in the group are excluded here; self is already excluded by the source data.
  useEffect(() => {
    if (!visible) return;
    const exclude = new Set(existingMembers ?? []);
    setContacts(onGetPhonebook().filter(c => !exclude.has(c.pubkey)));
    setQuery('');
    // Intentionally keyed on `visible` only — we snapshot the book once per open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return contacts;
    return contacts.filter(
      c => (c.name?.toLowerCase().includes(q) ?? false) || c.npub.toLowerCase().includes(q),
    );
  }, [contacts, query]);
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={s.overlay} onPress={onClose}>
        <Pressable style={s.sheet} onPress={e => e.stopPropagation()}>
          <Text style={s.sheetTitle}>Add from contacts</Text>
          <View style={s.pickSearch}>
            <Text style={s.pickSearchIcon}>🔍</Text>
            <TextInput
              style={s.pickSearchInput}
              value={query}
              onChangeText={setQuery}
              placeholder="Search names or npubs…"
              placeholderTextColor={colors.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
              accessibilityLabel="contact-picker-search"
            />
          </View>
          <FlatList
            style={s.pickList}
            data={filtered}
            keyExtractor={c => c.pubkey}
            keyboardShouldPersistTaps="handled"
            ListEmptyComponent={<Text style={s.pickEmpty}>No contacts to add.</Text>}
            renderItem={({item}) => (
              <Pressable
                style={s.pickRow}
                onPress={() => onPick(item.pubkey)}
                accessibilityLabel={`pick-contact-${item.pubkey}`}>
                <GradientAvatar gradient={item.gradient} seed={item.npub} size={34} shape="circle" />
                <View style={s.pickRowBody}>
                  <Text style={s.pickName} numberOfLines={1}>{item.name?.trim() || shortNpub(item.npub)}</Text>
                  <Text style={s.pickNpub} numberOfLines={1}>{shortNpub(item.npub)}</Text>
                </View>
              </Pressable>
            )}
          />
          <View style={s.sheetBtns}>
            <Pressable style={s.sheetCancel} onPress={onClose}>
              <Text style={s.sheetCancelText}>Cancel</Text>
            </Pressable>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

// Edit-group sheet is now the SHARED EditChannelModal (variant="group") — see the render below.
// This removes the near-duplicate group editor so channels and groups edit through one component.

// ── A single chat message + its threaded replies ──────────────────────────────────────────────
// React.memo'd (parity with BroadcastCard/ChannelView) with a custom comparator: several props here
// (reactions/bubbleReactions arrays, the `interactions` object) are rebuilt fresh by the parent on
// every render even when their CONTENT is unchanged, and a default shallow-compare memo would be
// defeated by that alone. Compare the underlying values instead — see the comparator below.
const MessageItem = React.memo(function MessageItem({
  item,
  adminSet,
  currentUserPubkey,
  authored = false,
  isAdmin = false,
  interactions,
  reactionEmojis,
  reactions,
  onReactEmoji,
  commentCount,
  onGetThread,
  onPostComment,
  getAuthorName,
  getAuthorGradient,
  onLookupEvent,
  onOpenRef,
  onOpenInviteLink,
  onStartEdit,
  canEdit,
  quote,
  onReply,
  onEnableReplies,
  onOpenPromoted,
  promotedReplyCount,
  onSaveToEmbed,
  bubbleReactions,
  onShowReactors,
  isPinned,
  onTogglePin,
  pinnedExpanded,
  onTogglePinExpand,
  status,
  reason,
  onRetry,
  onCancel,
}: {
  item: Event;
  adminSet: Set<string>;
  currentUserPubkey?: string;
  /** Authored-card layout (broadcast / private channels) vs chat bubbles (group chats). */
  authored?: boolean;
  /** Quoted-reply card rendered inside the bubble when this message replies to another. */
  quote?: React.ReactNode;
  /** Swipe-to-reply trigger (group chat bubbles only). */
  onReply?: () => void;
  isAdmin?: boolean;
  /** Current open/closed state of this post's comments. */
  interactions?: PostInteractions;
  /** Admin-only toggle of this post's replies. */
  onSetInteractions?: (perm: PostInteractions) => void;
  reactionEmojis: string[];
  reactions: EmojiTally[];
  onReactEmoji?: (messageId: string, messagePubkey: string, emoji: string) => void;
  commentCount: number;
  onGetThread?: (messageId: string) => CommentNode[];
  onPostComment?: (messageId: string, messagePubkey: string, messageKind: number, content: string) => void;
  getAuthorName?: (pubkey: string) => string | undefined;
  getAuthorGradient?: (pubkey: string) => GradientSpec | undefined;
  onLookupEvent?: (id: string) => NostrEventSummary | null;
  onOpenRef?: (id: string) => void;
  /** Tap a `stiq://channel/<id>` invite card in a message body → run the in-app accept-invite flow. */
  onOpenInviteLink?: (url: string) => void;
  onStartEdit?: (id: string, content: string) => void;
  canEdit?: boolean;
  /** Author (No.5): promote this post into a feed thread ("enable replies"). */
  onEnableReplies?: (message: Event) => void;
  /** Open the feed thread a promoted post points to. */
  onOpenPromoted?: (feedId: string) => void;
  /** No.3: reply count of this post's feed thread when promoted. */
  promotedReplyCount?: number;
  /** ⋯ → Save to embed later — bookmark this post to reference in a future post. */
  onSaveToEmbed?: () => void;
  /** Any-emoji reaction tallies for a group-chat bubble (non-broadcast). */
  bubbleReactions?: EmojiTally[];
  /** Long-press a reaction chip → open the "who reacted" list. */
  onShowReactors?: () => void;
  /** Whether this post is the space's pinned message. */
  isPinned?: boolean;
  /** Admin action: pin/unpin this post (shown on broadcast/private cards). */
  onTogglePin?: () => void;
  /** Whether the pinned bar is expanded. */
  pinnedExpanded?: boolean;
  /** Toggle the pinned-bar expand/collapse. */
  onTogglePinExpand?: () => void;
  /** Optimistic send status (broadcast/private-channel posts only; parity with ChannelView). */
  status?: SendStatus;
  /** Relay's rejection reason (shown as muted subtext under "failed"). */
  reason?: string;
  onRetry?: () => void;
  onCancel?: () => void;
}): React.JSX.Element {
  const [menuOpen, setMenuOpen] = useState(false);
  const author = (pk: string): string =>
    pk === currentUserPubkey ? 'You' : (getAuthorName?.(pk)?.trim() || short(pk));
  const npub = npubFor(item.pubkey);
  const name = author(item.pubkey);
  const isMine = item.pubkey === currentUserPubkey;
  const it = interactions ?? {comments: false, reactions: false};

  // Private/broadcast channel posts render the shared BroadcastCard — identical to a public channel
  // post save for the author header (reaction chips + comment counter + tap-to-comment + edit).
  if (authored) {
    return (
      <View style={s.msg}>
        <BroadcastCard
          event={item}
          showAuthor
          authorName={name}
          authorGradient={getAuthorGradient?.(item.pubkey)}
          authorTrailing={adminSet.has(item.pubkey) ? <Text style={s.adminBadgeSm}>ADMIN</Text> : undefined}
          status={status}
          reason={reason}
          onRetry={onRetry}
          onCancel={onCancel}
          reactionEmojis={reactionEmojis}
          reactions={reactions}
          onReact={onReactEmoji ? emoji => onReactEmoji(item.id, item.pubkey, emoji) : undefined}
          commentsEnabled={it.comments || isAdmin}
          commentCount={commentCount}
          onGetThread={onGetThread}
          onPostComment={onPostComment ? c => onPostComment(item.id, item.pubkey, item.kind, c) : undefined}
          getCommentAuthorName={getAuthorName}
          getCommentAuthorGradient={getAuthorGradient}
          onLookupEvent={onLookupEvent}
          onOpenRef={onOpenRef}
          onOpenInviteLink={onOpenInviteLink}
          isMine={isMine}
          edited={item.tags.some(t => t[0] === 'edited')}
          onEdit={canEdit && onStartEdit ? () => onStartEdit(item.id, decodeNameHeader(item.content).text) : undefined}
          onEnableReplies={onEnableReplies && isMine ? () => onEnableReplies(item) : undefined}
          onOpenPromoted={onOpenPromoted}
          promotedReplyCount={promotedReplyCount}
          onSaveToEmbed={onSaveToEmbed}
          isPinned={isPinned}
          onTogglePin={onTogglePin}
          pinnedExpanded={pinnedExpanded}
          onTogglePinExpand={onTogglePinExpand}
        />
      </View>
    );
  }

  // Group chat: a left/right bubble with a minimal ⋯ (copy link only — no replies).
  const copyLink = (): void => {
    Clipboard.setString(nostrLinkForEvent({id: item.id, author: item.pubkey}));
    Alert.alert('Link copied');
    setMenuOpen(false);
  };
  return (
    <SwipeToReply onReply={onReply ?? (() => {})} enabled={!!onReply}>
    <View style={s.msg}>
      <ChatBubble
        mine={isMine}
        content={decodeNameHeader(item.content).text}
        senderName={isMine ? undefined : name}
        senderSeed={npub}
        quote={quote}
        onMenu={() => setMenuOpen(true)}
        reactions={bubbleReactions}
        onReactEmoji={onReactEmoji ? emoji => onReactEmoji(item.id, item.pubkey, emoji) : undefined}
        onShowReactors={onShowReactors}
        onLookupEvent={onLookupEvent}
        onOpenNostrPost={onOpenRef}
        onOpenInviteLink={onOpenInviteLink}
      />
      <Modal visible={menuOpen} transparent animationType="fade" onRequestClose={() => setMenuOpen(false)}>
        <Pressable style={s.actionBackdrop} onPress={() => setMenuOpen(false)} />
        <View style={s.actionWrap}>
          {onReactEmoji && (
            <View style={s.reactBarCard}>
              <ReactionBar onPick={emoji => { onReactEmoji(item.id, item.pubkey, emoji); setMenuOpen(false); }} />
            </View>
          )}
          <View style={s.actionCard}>
            <Pressable style={[s.actionRow, s.actionRowLast]} onPress={copyLink} accessibilityLabel={`copy-link-${item.id}`}>
              <Text style={s.actionIcon}>🔗</Text>
              <Text style={s.actionLabel}>Copy link</Text>
            </Pressable>
          </View>
          <Pressable style={s.actionCancel} onPress={() => setMenuOpen(false)}>
            <Text style={s.actionCancelText}>Cancel</Text>
          </Pressable>
        </View>
      </Modal>
    </View>
    </SwipeToReply>
  );
}, (prev, next) => {
  const sameTallies = (a: EmojiTally[], b: EmojiTally[]): boolean =>
    a.length === b.length && a.every((r, i) => {
      const n = b[i];
      return !!n && r.emoji === n.emoji && r.count === n.count && r.mine === n.mine;
    });
  return (
    prev.item.id === next.item.id &&
    prev.item.content === next.item.content &&
    prev.item.pubkey === next.item.pubkey &&
    prev.item.tags.some(t => t[0] === 'edited') === next.item.tags.some(t => t[0] === 'edited') &&
    promotedFeedId(prev.item) === promotedFeedId(next.item) &&
    prev.authored === next.authored &&
    prev.isAdmin === next.isAdmin &&
    prev.currentUserPubkey === next.currentUserPubkey &&
    prev.canEdit === next.canEdit &&
    prev.commentCount === next.commentCount &&
    prev.promotedReplyCount === next.promotedReplyCount &&
    prev.isPinned === next.isPinned &&
    prev.pinnedExpanded === next.pinnedExpanded &&
    prev.status === next.status &&
    prev.reason === next.reason &&
    prev.onRetry === next.onRetry &&
    prev.onCancel === next.onCancel &&
    (prev.interactions?.comments ?? false) === (next.interactions?.comments ?? false) &&
    (prev.interactions?.reactions ?? false) === (next.interactions?.reactions ?? false) &&
    prev.adminSet.has(prev.item.pubkey) === next.adminSet.has(next.item.pubkey) &&
    prev.quote === next.quote &&
    prev.onReply === next.onReply &&
    prev.onTogglePin === next.onTogglePin &&
    prev.onEnableReplies === next.onEnableReplies &&
    prev.onStartEdit === next.onStartEdit &&
    prev.onSaveToEmbed === next.onSaveToEmbed &&
    prev.onShowReactors === next.onShowReactors &&
    prev.onReactEmoji === next.onReactEmoji &&
    prev.getAuthorName === next.getAuthorName &&
    prev.getAuthorGradient === next.getAuthorGradient &&
    prev.onGetThread === next.onGetThread &&
    prev.onPostComment === next.onPostComment &&
    prev.onLookupEvent === next.onLookupEvent &&
    prev.onOpenRef === next.onOpenRef &&
    prev.onOpenInviteLink === next.onOpenInviteLink &&
    prev.onOpenPromoted === next.onOpenPromoted &&
    sameTallies(prev.reactions, next.reactions) &&
    sameTallies(prev.bubbleReactions ?? EMPTY_TALLIES, next.bubbleReactions ?? EMPTY_TALLIES)
  );
});

// ── main component ────────────────────────────────────────────────────────────────────────────
export function GroupView(props: GroupViewProps): React.JSX.Element {
  const {
    groupId, name, about, closed, isPrivate, gradient, broadcast = false, members, admins,
    pending = [], messages, currentUserPubkey, isMember, isAdmin, isOwner,
    onJoin, onLeave, onKick, onAddMember, onInviteMember, onEditGroup, onApprove, onDeny, onDelete, onTransfer,
    onPostChat, getMessageInteractions, onSetMessageInteractions, onBack,
    onOpenMember, onGetDisplayName,
    onGetChannelThread, onPostChannelComment, onGetReactionsByTarget, onReactWithEmoji,
    getAuthorGradient, onEditGroupMessage, onLookupEvent, onOpenRef, onOpenInviteLink, onEnableReplies, onOpenPromoted,
    getFeedReplyCount, allowVoice, pictureRules, picturesSpentBytes, pinnedMessageId, onSetPinned, onSaveReactions,
    sendStatus, sendReasons, onRetry, onCancel, draftStore, onLoadOlder, onGetPhonebook,
  } = props;
  // Type is fixed at creation. Derive the human label, avatar shape, and join model from the flags:
  //   private + broadcast  = Private channel (members read, admins post; join by invite OR request)
  //   private + !broadcast = Private group   (members read+write; INVITE-ONLY, no request)
  //   !private (+/- bcast) = Group chat / Broadcast (open join)
  const spaceLabel = broadcast && isPrivate ? 'Private channel' : isPrivate ? 'Private group' : broadcast ? 'Broadcast' : 'Group chat';
  const inviteOnly = !!isPrivate && !broadcast; // private group: an admin must add each member
  // A BROADCAST space (private channel / public broadcast) reads like a feed of authored cards
  // (NEWEST FIRST, top-anchored); everything else — a group chat OR a private GROUP (members
  // read+write) — is a bottom-anchored conversation of bubbles. `messages` arrives oldest-first.
  const channelFeed = broadcast;
  const orderedMessages = useMemo(
    () => (channelFeed ? messages.slice().reverse() : messages),
    [messages, channelFeed],
  );
  // Prefer the group's admin-configured reaction set (parsed GroupMeta.reactions); fall back to an
  // explicit reactionEmojis prop, then the standard default set for groups that never set one.
  const configuredReactions = props.reactions && props.reactions.length > 0 ? props.reactions : undefined;
  const reactionEmojis = configuredReactions ?? props.reactionEmojis ?? DEFAULT_REACTIONS_FALLBACK;
  // Comment counts + reaction tallies for the channel-card path, computed once per snapshot (mirrors
  // ChannelView). Cheap no-ops for plain group chats (channelFeed false → BroadcastCard not used).
  const commentCounts = useMemo(() => {
    const counts = new Map<string, number>();
    if (channelFeed && onGetChannelThread) {
      for (const m of messages) counts.set(m.id, onGetChannelThread(m.id)?.length ?? 0);
    }
    return counts;
  }, [channelFeed, messages, onGetChannelThread]);
  const reactionTallies = useMemo(() => {
    const map = new Map<string, EmojiTally[]>();
    if (!channelFeed) return map;
    const byTarget = onGetReactionsByTarget?.() ?? new Map<string, import('nostr-tools/pure').Event[]>();
    for (const m of messages) {
      map.set(m.id, tallyEmojiReactions(byTarget.get(m.id) ?? [], reactionEmojis, currentUserPubkey));
    }
    return map;
  }, [channelFeed, messages, onGetReactionsByTarget, reactionEmojis, currentUserPubkey]);
  // Group-chat bubbles react with ANY emoji (no configured set) — tally every emoji present.
  const bubbleTallies = useMemo(() => {
    const map = new Map<string, EmojiTally[]>();
    if (channelFeed) return map; // authored cards use the configured-set tallies instead
    const byTarget = onGetReactionsByTarget?.() ?? new Map<string, import('nostr-tools/pure').Event[]>();
    for (const m of messages) {
      const t = tallyAllReactions(byTarget.get(m.id) ?? [], currentUserPubkey);
      if (t.length) map.set(m.id, t);
    }
    return map;
  }, [channelFeed, messages, onGetReactionsByTarget, currentUserPubkey]);
  // No.3: reply count of each promoted post's feed thread (mirrors the feed post's own count).
  const promotedCounts = useMemo(() => {
    const counts = new Map<string, number>();
    if (channelFeed && getFeedReplyCount) {
      for (const m of messages) {
        const fid = promotedFeedId(m);
        if (fid) counts.set(m.id, getFeedReplyCount(fid));
      }
    }
    return counts;
  }, [channelFeed, messages, getFeedReplyCount]);
  const memberName = (pk: string): string =>
    pk === currentUserPubkey ? 'You' : (onGetDisplayName?.(pk)?.trim() || short(pk));
  const npubShort = (pk: string): string => shortenNpub(npubFor(pk), {lead: 11, tail: 3});
  const [draft, setDraft] = useState('');
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [pictureOpen, setPictureOpen] = useState(false);
  /** No.8: the full-screen WYSIWYG editor (opened by the composer's ⤢ expand button). */
  const [editorOpen, setEditorOpen] = useState(false);
  /** When set, the composer is editing this channel post (its raw text loaded into the draft). */
  const [editingId, setEditingId] = useState<string | null>(null);
  /** When set, the composer is replying to this message (swipe-to-reply, group chats only). */
  const [replyingTo, setReplyingTo] = useState<{id: string; name: string; text: string} | null>(null);
  // Messages by id so a reply can resolve its quoted parent's author + snippet.
  const byId = useMemo(() => {
    const m = new Map<string, Event>();
    for (const ev of messages) m.set(ev.id, ev);
    return m;
  }, [messages]);
  const beginReply = (ev: Event): void => {
    setEditingId(null);
    setReplyingTo({
      id: ev.id,
      name: memberName(ev.pubkey),
      text: inlineMediaSummary(decodeNameHeader(ev.content).text),
    });
  };
  // No.13b (group parity): swipe-to-reply sets `replyingTo` but nothing opened the keyboard —
  // focus the composer's input imperatively whenever a reply target is set, mirroring
  // ConversationView's Composer (MessageComposer is forwardRef precisely for this).
  const composerInputRef = useRef<TextInput>(null);
  useEffect(() => {
    if (replyingTo) composerInputRef.current?.focus();
  }, [replyingTo]);
  const jumpTo = (id: string): void => {
    const idx = orderedMessages.findIndex(m => m.id === id);
    if (idx >= 0) {
      try { listRef.current?.scrollToIndex({index: idx, viewPosition: 0.5, animated: true}); } catch { /* unmeasured */ }
    }
  };
  const [infoOpen, setInfoOpen] = useState(false);
  const [pinnedExpanded, setPinnedExpanded] = useState(false);
  const [reactorsSheet, setReactorsSheet] = useState<EmojiTally[] | null>(null);
  const [inviteNpub, setInviteNpub] = useState('');
  const [inviteLinkCopied, setInviteLinkCopied] = useState(false);
  const [addMemberOpen, setAddMemberOpen] = useState(false);
  const sendInvite = (): void => {
    const raw = inviteNpub.trim();
    if (!raw) return;
    let hex: string | null = null;
    try {
      if (raw.startsWith('npub1')) { const d = nip19.decode(raw); if (d.type === 'npub') hex = d.data; }
      else if (/^[0-9a-f]{64}$/i.test(raw)) hex = raw.toLowerCase();
    } catch { /* invalid encoding */ }
    if (!hex) { Alert.alert('Enter a valid npub'); return; }
    onInviteMember?.(hex);
    setInviteNpub('');
    Alert.alert('Invite sent', 'They’ll get a private message with a link to join.');
  };
  const [editOpen, setEditOpen] = useState(false);
  // Saved embeds (composer's 🔖 picker) — the same self-contained module ChannelView uses, so
  // groups/broadcasts get the identical "save to embed later" + reference-insert affordance.
  const [savedSheetOpen, setSavedSheetOpen] = useState(false);
  const [savedVersion, setSavedVersion] = useState(0);
  useEffect(() => { void ensureSavedEmbedsLoaded().then(() => setSavedVersion(v => v + 1)); }, []);
  // savedVersion is a deliberate invalidation counter, not a data dependency: the callback reads
  // the module-level saved-embeds cache synchronously, and the bump forces a re-read after load.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const savedEmbeds: SavedEmbed[] = useMemo(() => listSavedEmbeds().slice(), [savedVersion]);
  const editorEmbeds: ChannelEditorEmbed[] = useMemo(
    () => savedEmbeds.map(it => {
      // A SPACE embed (channel/private group) renders as a channel-card row — label/name only, no
      // post snippet — and carries its precomputed stiq:space token (name isn't recoverable from
      // onLookupEvent, which resolves post ids, not space coordinates).
      if (it.kind === 30311 || it.kind === 39000) {
        return {
          id: it.id,
          pubkey: it.pubkey,
          label: spaceEmbedLabel(it.kind, it.private),
          title: it.name?.trim() || 'Saved space',
          snippet: '',
          uri: savedEmbedUri(it),
        };
      }
      const summary = onLookupEvent?.(it.id);
      return {
        id: it.id,
        pubkey: it.pubkey,
        label: referencedLabel(it.kind),
        title: summary?.name?.trim() || 'Saved post',
        snippet: decodeNameHeader(summary?.content ?? '').text.replace(/\s+/g, ' ').trim(),
      };
    }),
    [savedEmbeds, onLookupEvent],
  );
  const handleSaveEmbed = (id: string, pubkey: string, kind: number): void => {
    void saveEmbed({id, pubkey, kind}, Math.floor(Date.now() / 1000))
      .then(added => {
        setSavedVersion(v => v + 1);
        Alert.alert(added ? 'Saved to embed later' : 'Already saved');
      })
      .catch(() => {
        // saveEmbed already reverted its in-memory list on a failed write — just surface it.
        Alert.alert('Could not save', 'Please try again.');
      });
  };
  const handleRemoveEmbed = (id: string): void => {
    void removeEmbed(id)
      .then(() => setSavedVersion(v => v + 1))
      .catch(() => {
        Alert.alert('Could not remove', 'Please try again.');
      });
  };
  // Tap a saved item → append its embed token to the draft. A SPACE embed appends the stiq:space
  // token (renders as a channel card); anything else appends the nostr:nevent reference — savedEmbedUri
  // branches on item.kind so this is correct for both.
  const embedSaved = (it: SavedEmbed): void => {
    const uri = savedEmbedUri(it);
    setDraft(prev => (prev.trim() ? `${prev.trimEnd()}\n${uri}` : uri));
    setSavedSheetOpen(false);
  };
  const listRef = useRef<FlatList<Event>>(null);
  // Return-to-latest: a channelFeed puts newest at the TOP (offset 0); a chat puts it at the
  // BOTTOM (scrollToEnd). The button anchors + points accordingly.
  const jump = useReturnToLatest(channelFeed ? 'top' : 'bottom');
  const scrollToLatest = (): void => {
    if (channelFeed) listRef.current?.scrollToOffset({offset: 0, animated: true});
    else listRef.current?.scrollToEnd({animated: true});
  };
  const startEdit = (id: string, content: string): void => { setEditingId(id); setDraft(decodeNameHeader(content).text); };
  const cancelEdit = (): void => { setEditingId(null); setDraft(''); };

  // Scroll-back pagination (No.3): fire onLoadOlder near the list's older end, with a simple
  // re-entrancy guard — don't refire within 1.5s of the last call UNLESS the message count has
  // since grown (a page actually landed), so a fling doesn't spam repeated fetches for one gesture.
  const loadOlderGuardRef = useRef({lastCalledAt: 0, lastLength: messages.length});
  const handleEndReached = useCallback(() => {
    if (!onLoadOlder) return;
    const guard = loadOlderGuardRef.current;
    const now = Date.now();
    if (now - guard.lastCalledAt < 1500 && messages.length === guard.lastLength) return;
    guard.lastCalledAt = now;
    guard.lastLength = messages.length;
    onLoadOlder();
  }, [onLoadOlder, messages.length]);

  // In-progress message autosave (No.7): an unsent draft persists per group/broadcast and is restored
  // on reopen. The slot holds only the NEW message — never an edit-in-progress (gated on !editingId).
  const draftLoc = useMemo<DraftLocation>(
    () => ({kind: 'channel', channelId: groupId, channelType: broadcast ? 'broadcast' : 'private', channelName: name}),
    [groupId, broadcast, name],
  );
  const slot = useInProgressDraft(draftStore, draftLoc);
  useEffect(() => {
    void slot.load().then(c => { if (c != null) setDraft(c); });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const adminSet = useMemo(() => new Set(admins), [admins]);
  // Shape encodes the type (Channels 2.0): private channel = diamond, a public broadcast reads like an
  // open community = octagon, and everything else (group chat / private group) is a hexagon "group".
  const avatarShape: AvatarShape = broadcast && isPrivate ? 'diamond' : broadcast ? 'octagon' : 'hexagon';

  // Group notification mute (info sheet toggle).
  const muteId = `grp:${groupId}`;
  const [muted, setMuted] = useState(false);
  useEffect(() => { void isSourceMuted(muteId).then(setMuted); }, [muteId]);
  const handleMuteToggle = (): void => {
    void toggleMute(muteId)
      .then(setMuted)
      .catch(() => {
        // toggleMute already reverted its in-memory mute-set on a failed write, and `muted` was
        // never optimistically flipped here — just tell the user it didn't take.
        Alert.alert('Could not update mute setting', 'Please try again.');
      });
  };

  const sendText = (raw: string): void => {
    const text = raw.trim();
    if (!text) return;
    if (editingId) {
      onEditGroupMessage?.(editingId, text);
      setEditingId(null);
    } else {
      onPostChat(text, replyingTo?.id);
      setReplyingTo(null);
      slot.clear();
    }
    setDraft('');
    setEditorOpen(false);
  };
  const send = (): void => sendText(draft);

  // Chat FlatList windowing + a stable renderItem (parity with ChannelView's renderCard): an inline
  // renderItem re-created every render (e.g. on every composer keystroke, since `draft` lives at
  // this component's root) forces VirtualizedList to rebuild every visible row's props, and MessageItem
  // (React.memo'd above) got fresh per-row closures every time regardless. `msgHandlersRef` carries
  // the volatile pieces (startEdit/beginReply/handleSaveEmbed/bubbleTallies/…) so renderRow's own
  // useCallback identity only changes when something it actually reads changes — NOT on a keystroke —
  // and `rowHandlersRef` caches one closure bundle per message id so a renderRow call only allocates
  // for ids it has never seen. Every cached closure dereferences the ref at CALL time, so nothing here
  // goes stale even though the closures themselves are never recreated for a row's lifetime.
  const msgHandlersRef = useRef({
    byId, beginReply, handleSaveEmbed, bubbleTallies, setReactorsSheet,
    onSetPinned, pinnedMessageId, startEdit, onRetry, onCancel,
  });
  msgHandlersRef.current = {
    byId, beginReply, handleSaveEmbed, bubbleTallies, setReactorsSheet,
    onSetPinned, pinnedMessageId, startEdit, onRetry, onCancel,
  };
  // `onStartEdit` is shared by every row (not per-message), so it gets one permanently-stable
  // wrapper instead of a per-row cache entry — it always calls through to the current `startEdit`.
  const stableStartEdit = useCallback(
    (id: string, content: string) => msgHandlersRef.current.startEdit(id, content),
    [],
  );
  // Likewise `onTogglePinExpand` flips one piece of top-level state shared by every row.
  const togglePinExpand = useCallback(() => setPinnedExpanded(e => !e), []);

  interface RowHandlers {
    onReply: () => void;
    onSaveToEmbed: () => void;
    onShowReactors: () => void;
    onTogglePin: () => void;
    onRetryMessage: () => void;
    onCancelMessage: () => void;
  }
  const rowHandlersRef = useRef(new Map<string, RowHandlers>());
  // useCallback (empty deps) so getRowHandlers itself has a permanently-stable identity — it's a
  // dependency of renderRow below, and everything it touches is reached via refs.
  const getRowHandlers = useCallback((id: string): RowHandlers => {
    const existing = rowHandlersRef.current.get(id);
    if (existing) return existing;
    const row: RowHandlers = {
      onReply: () => {
        const h = msgHandlersRef.current;
        const ev = h.byId.get(id);
        if (ev) h.beginReply(ev);
      },
      onSaveToEmbed: () => {
        const h = msgHandlersRef.current;
        const ev = h.byId.get(id);
        if (ev) h.handleSaveEmbed(ev.id, ev.pubkey, ev.kind);
      },
      onShowReactors: () => {
        const h = msgHandlersRef.current;
        const t = h.bubbleTallies.get(id);
        if (t && t.length) h.setReactorsSheet(t);
      },
      onTogglePin: () => {
        const h = msgHandlersRef.current;
        h.onSetPinned?.(id === h.pinnedMessageId ? null : id);
      },
      onRetryMessage: () => msgHandlersRef.current.onRetry?.(id),
      onCancelMessage: () => msgHandlersRef.current.onCancel?.(id),
    };
    rowHandlersRef.current.set(id, row);
    return row;
  }, []);
  // Bounded cache — same pattern as feed's `_itemCache`: once it outgrows the live message set, drop
  // entries for ids no longer present so a long session can't grow it without bound.
  if (rowHandlersRef.current.size > messages.length * 2 + 64) {
    const live = new Set(messages.map(m => m.id));
    for (const id of rowHandlersRef.current.keys()) {
      if (!live.has(id)) rowHandlersRef.current.delete(id);
    }
  }

  const renderRow = useCallback(
    ({item}: {item: Event}) => {
      // Group-chat bubbles support swipe-to-reply with an in-bubble quote; the parent is resolved
      // from the in-memory map (a generic placeholder when it hasn't loaded yet). `memberName` and
      // `jumpTo` are read directly (not as deps below) — both only depend on values already tracked
      // (currentUserPubkey/onGetDisplayName, byId/orderedMessages), so a stale closure reference to
      // either produces identical output as long as those tracked deps haven't changed.
      let quote: React.ReactNode;
      if (!channelFeed) {
        const parentId = groupReplyParentId(item);
        if (parentId) {
          const parent = byId.get(parentId);
          quote = (
            <QuotedReply
              tone={item.pubkey === currentUserPubkey ? 'onAccent' : 'default'}
              name={parent ? memberName(parent.pubkey) : 'Message'}
              text={parent ? inlineMediaSummary(decodeNameHeader(parent.content).text) : ''}
              onPress={() => jumpTo(parentId)}
            />
          );
        }
      }
      const row = getRowHandlers(item.id);
      return (
        <MessageItem
          item={item}
          adminSet={adminSet}
          currentUserPubkey={currentUserPubkey}
          authored={channelFeed}
          isAdmin={isAdmin}
          interactions={getMessageInteractions?.(item.id)}
          onSetInteractions={
            onSetMessageInteractions ? perm => onSetMessageInteractions(item.id, perm) : undefined
          }
          reactionEmojis={reactionEmojis}
          reactions={reactionTallies.get(item.id) ?? EMPTY_TALLIES}
          onReactEmoji={onReactWithEmoji}
          bubbleReactions={bubbleTallies.get(item.id)}
          onShowReactors={row.onShowReactors}
          commentCount={commentCounts.get(item.id) ?? 0}
          onGetThread={onGetChannelThread}
          onPostComment={onPostChannelComment}
          getAuthorName={onGetDisplayName ?? undefined}
          getAuthorGradient={getAuthorGradient}
          onLookupEvent={onLookupEvent}
          onOpenRef={onOpenRef}
          onOpenInviteLink={onOpenInviteLink}
          onStartEdit={stableStartEdit}
          canEdit={!!currentUserPubkey && item.pubkey === currentUserPubkey && !!onEditGroupMessage}
          quote={quote}
          onReply={!channelFeed && isMember ? row.onReply : undefined}
          // Promote publishes to the PUBLIC feed — never offer it in a PRIVATE space (members-only
          // content must not be one-tap publishable to everyone).
          onEnableReplies={isPrivate ? undefined : onEnableReplies}
          onOpenPromoted={onOpenPromoted}
          promotedReplyCount={promotedCounts.get(item.id)}
          onSaveToEmbed={row.onSaveToEmbed}
          isPinned={item.id === pinnedMessageId}
          onTogglePin={isAdmin && onSetPinned ? row.onTogglePin : undefined}
          pinnedExpanded={pinnedExpanded}
          onTogglePinExpand={togglePinExpand}
          status={sendStatus?.get(item.id)}
          reason={sendReasons?.get(item.id)}
          onRetry={onRetry ? row.onRetryMessage : undefined}
          onCancel={onCancel ? row.onCancelMessage : undefined}
        />
      );
    },
    // NOTE: `draft`/typing state is deliberately NOT a dependency — a keystroke must not re-create
    // renderRow and churn every visible row. `memberName`/`jumpTo` are deliberately omitted too (see
    // the comment inside): their real inputs (currentUserPubkey, byId) are already listed here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      channelFeed, byId, currentUserPubkey, adminSet, isAdmin, getMessageInteractions,
      onSetMessageInteractions, reactionEmojis, reactionTallies, onReactWithEmoji, bubbleTallies,
      commentCounts, onGetChannelThread, onPostChannelComment, onGetDisplayName, getAuthorGradient,
      onLookupEvent, onOpenRef, stableStartEdit, onEditGroupMessage, isMember, isPrivate,
      onEnableReplies, onOpenPromoted, promotedCounts, pinnedMessageId, onSetPinned, pinnedExpanded,
      togglePinExpand, getRowHandlers, sendStatus, sendReasons, onRetry, onCancel,
    ],
  );

  return (
    <View style={s.root}>
      {/* Header */}
      <SpaceHeader
        leading={<SpaceBackButton onPress={onBack} />}
        gradient={gradient}
        seed={groupId}
        shape={avatarShape}
        avatarSize={40}
        name={name}
        subtitle={`${spaceLabel} · ${members.length} member${members.length === 1 ? '' : 's'} ›`}
        onPressBody={() => setInfoOpen(true)}
        bodyAccessibilityLabel="group-info"
        trailing={
          isMember ? (
            <StatusPill label="Joined" />
          ) : inviteOnly ? (
            <StatusPill label="Invite only" />
          ) : (
            <Pressable style={[s.pill, s.join]} onPress={onJoin} accessibilityLabel="join-group">
              <Text style={s.pillText}>{closed ? 'Request' : 'Join'}</Text>
            </Pressable>
          )
        }
      />

      {/* Private channel banner (mockup: a sunken strip under the header). A private, non-broadcast
          space is END-TO-END ENCRYPTED — show the lock affordance so members know the relay can't
          read it. (Broadcast spaces are public by design, so no lock.) */}
      {isPrivate && (
        <View style={s.privateBanner}>
          <Text style={s.privateBannerText}>
            🔐 {inviteOnly ? 'Invite-only' : 'Members-only'} · {admins.length} admin{admins.length === 1 ? '' : 's'} · {members.length} member{members.length === 1 ? '' : 's'}
          </Text>
          <View style={s.encBadge} accessibilityLabel="encrypted-badge">
            <Icon name="🔒" size={12} />
            <Text style={s.encBadgeText}>Encrypted</Text>
          </View>
        </View>
      )}

      {/* Pending join requests (admin only) */}
      {isAdmin && pending.length > 0 && (
        <View style={s.pendingPanel}>
          <Text style={s.pendingTitle}>Join requests ({pending.length})</Text>
          {pending.map(pk => (
            <View key={pk} style={s.memberRow}>
              <GradientAvatar seed={npubFor(pk)} size={24} style={s.avatar} />
              <Text style={s.memberId} numberOfLines={1}>{short(pk)}</Text>
              <View style={s.memberActions}>
                <Pressable style={s.approveBtn} onPress={() => onApprove?.(pk)} accessibilityLabel={`approve-${pk}`}>
                  <Text style={s.approveText}>Approve</Text>
                </Pressable>
                <Pressable style={s.denyBtn} onPress={() => onDeny?.(pk)} accessibilityLabel={`deny-${pk}`}>
                  <Text style={s.denyText}>Deny</Text>
                </Pressable>
              </View>
            </View>
          ))}
        </View>
      )}

      {/* Group info bottom sheet (tap header) — members, mute, leave. */}
      <Modal visible={infoOpen} transparent animationType="slide" onRequestClose={() => setInfoOpen(false)}>
        <Pressable style={s.sheetBackdrop} onPress={() => setInfoOpen(false)} />
        <View style={s.infoSheet}>
          <View style={s.sheetHandle} />
          <ScrollView contentContainerStyle={s.sheetContent}>
            <View style={s.sheetHead}>
              <GradientAvatar gradient={gradient} seed={groupId} size={72} shape={avatarShape} radius={radius.lg} />
              <Text style={s.sheetName}>{name}</Text>
              <Text style={s.sheetSub}>
                {spaceLabel} · {members.length} member{members.length === 1 ? '' : 's'}
              </Text>
              {about ? <Text style={s.sheetAbout}>{about}</Text> : null}
            </View>

            <View style={s.memberCard}>
              <Text style={s.memberCardLabel}>MEMBERS · {members.length}</Text>
              {members.map(pk => {
                const isThisAdmin = adminSet.has(pk);
                const isMe = pk === currentUserPubkey;
                return (
                  <Pressable
                    key={pk}
                    style={s.memberRow2}
                    disabled={!onOpenMember || isMe}
                    onPress={() => onOpenMember?.(pk)}
                    accessibilityLabel={`member-${pk}`}>
                    <GradientAvatar seed={npubFor(pk)} size={40} radius={20} />
                    <View style={s.memberText}>
                      <Text style={s.memberName} numberOfLines={1}>{memberName(pk)}</Text>
                      <Text style={s.memberNpub} numberOfLines={1}>{npubShort(pk)}</Text>
                    </View>
                    {isThisAdmin && <Text style={s.memberAdmin}>ADMIN</Text>}
                    {isMe && <Text style={s.memberYou}>you</Text>}
                    {isAdmin && !isMe && (
                      <View style={s.memberActions}>
                        {!isThisAdmin && onAddMember && (
                          <Pressable style={s.promoteBtn} onPress={() => onAddMember(pk, true)} accessibilityLabel={`promote-${pk}`}>
                            <Text style={s.promoteTxt}>Promote</Text>
                          </Pressable>
                        )}
                        {isThisAdmin && onAddMember && (
                          <Pressable style={s.demoteBtn} onPress={() => onAddMember(pk, false)} accessibilityLabel={`demote-${pk}`}>
                            <Text style={s.demoteTxt}>Demote</Text>
                          </Pressable>
                        )}
                        {isOwner && onTransfer && (
                          <Pressable style={s.transferBtn} onPress={() => onTransfer(pk)} accessibilityLabel={`transfer-${pk}`}>
                            <Text style={s.transferTxt}>Owner</Text>
                          </Pressable>
                        )}
                        <Pressable style={s.kickBtn} onPress={() => onKick(pk)} accessibilityLabel={`kick-${pk}`}>
                          <Text style={s.kickText}>Kick</Text>
                        </Pressable>
                      </View>
                    )}
                  </Pressable>
                );
              })}
              {members.length === 0 && <Text style={s.empty}>No members loaded yet.</Text>}
              {isAdmin && onAddMember && (
                <Pressable style={s.addMemberBtn} onPress={() => { setInfoOpen(false); setAddMemberOpen(true); }} accessibilityLabel="add-member">
                  <Text style={s.addMemberText}>+ Add member by pubkey</Text>
                </Pressable>
              )}
            </View>

            {/* Invite a member (private channels): a unique, targeted invite the recipient must accept. */}
            {onInviteMember && isAdmin && (isPrivate || closed) && (
              <View style={s.memberCard}>
                <Text style={s.memberCardLabel}>INVITE A MEMBER</Text>
                <Text style={s.inviteHint}>Send a private invite by npub. They choose to join to get in.</Text>
                <View style={s.inviteRow}>
                  <TextInput
                    style={s.inviteInput}
                    value={inviteNpub}
                    onChangeText={setInviteNpub}
                    placeholder="npub1…"
                    placeholderTextColor={colors.textMuted}
                    autoCapitalize="none"
                    autoCorrect={false}
                    accessibilityLabel="invite-npub"
                  />
                  <Pressable style={s.inviteBtn} onPress={sendInvite} accessibilityLabel="send-invite">
                    <Text style={s.inviteBtnText}>Send invite</Text>
                  </Pressable>
                </View>
                <Pressable
                  style={s.copyInviteBtn}
                  onPress={() => {
                    Clipboard.setString(buildInviteLink(groupId));
                    setInviteLinkCopied(true);
                    setTimeout(() => setInviteLinkCopied(false), 2000);
                  }}
                  accessibilityLabel="copy-invite-link">
                  <Text style={s.copyInviteText}>{inviteLinkCopied ? 'Copied ✓' : '🔗 Copy invite link'}</Text>
                </Pressable>
              </View>
            )}

            <Pressable style={s.muteRow} onPress={handleMuteToggle}>
              <Text style={s.muteLabel}>🔕 Mute notifications</Text>
              <Switch value={muted} onValueChange={handleMuteToggle} trackColor={{true: colors.accent, false: colors.borderLight}} thumbColor={colors.onAccent} />
            </Pressable>

            {isAdmin && onEditGroup && (
              <Pressable style={s.sheetEditBtn} onPress={() => { setInfoOpen(false); setEditOpen(true); }} accessibilityLabel="edit-group">
                <Text style={s.sheetEditText}>Edit group</Text>
              </Pressable>
            )}
            {isMember && (
              <Pressable style={s.leaveBtn} onPress={() => { setInfoOpen(false); onLeave(); }}>
                <Text style={s.leaveBtnText}>Leave group</Text>
              </Pressable>
            )}
          </ScrollView>
        </View>
      </Modal>

      {/* Chat */}
      <View style={s.chatWrap}>
      <FlatList
        ref={listRef}
        style={s.chat}
        data={orderedMessages}
        keyExtractor={m => m.id}
        onScroll={jump.onScroll}
        onMomentumScrollEnd={jump.onScroll}
        onScrollEndDrag={jump.onScroll}
        scrollEventThrottle={16}
        // Windowing parity with ChannelView's broadcast feed — this chat can grow just as long, and
        // had no windowing props at all before (every message stayed mounted forever).
        removeClippedSubviews
        maxToRenderPerBatch={6}
        windowSize={11}
        initialNumToRender={10}
        onContentSizeChange={() => { if (!channelFeed) listRef.current?.scrollToEnd({animated: false}); }}
        onEndReached={handleEndReached}
        onEndReachedThreshold={0.3}
        // A tap on a link chip / REFERENCED card must register even while the composer keyboard is
        // still up (parity with the DM chat list) — without this the first tap only dismisses it.
        keyboardShouldPersistTaps="handled"
        ListEmptyComponent={<Text style={s.empty}>No messages yet.</Text>}
        renderItem={renderRow}
      />
        <JumpButton visible={jump.showJump} direction={channelFeed ? 'up' : 'down'} onPress={scrollToLatest} />
      </View>

      {/* Composer — only members may post (relay enforces this too). In a broadcast channel,
          only admins post top-level; everyone else is a read-only audience. */}
      {broadcast && !isAdmin ? (
        <Text style={s.joinHint}>
          {isMember
            ? 'Audience — only admins can post here.'
            : (closed ? 'Request to join — an admin must approve you.' : 'Join to follow this broadcast channel.')}
        </Text>
      ) : isMember ? (
        <>
          {editingId && (
            <View style={s.editingBar}>
              <Text style={s.editingText}>✏️ Editing message</Text>
              <Pressable onPress={cancelEdit} hitSlop={8}>
                <Text style={s.editingCancel}>Cancel</Text>
              </Pressable>
            </View>
          )}
          {replyingTo && !editingId && (
            <View style={s.replyBar}>
              <QuotedReply name={replyingTo.name} text={replyingTo.text} onClose={() => setReplyingTo(null)} />
            </View>
          )}
          <ChannelComposer
            ref={composerInputRef}
            value={draft}
            onChangeText={v => { setDraft(v); if (!editingId) slot.persist(v); }}
            placeholder={editingId ? 'Edit your message…' : 'Message'}
            onSend={send}
            onEmbed={() => setSavedSheetOpen(true)}
            onExpand={() => setEditorOpen(true)}
            onRecordVoice={allowVoice ? () => setVoiceOpen(true) : undefined}
            onAddPicture={pictureRules?.allow ? () => setPictureOpen(true) : undefined}
            accessibilityInput="group-composer"
            accessibilitySend="group-send"
          />
          {allowVoice && (
            <VoiceComposer
              visible={voiceOpen}
              onClose={() => setVoiceOpen(false)}
              onSend={voice => {
                setDraft(d => `${d}${d && !/\s$/.test(d) ? ' ' : ''}${encodeInlineVoice(voice)} `);
                setVoiceOpen(false);
              }}
            />
          )}
          <PictureComposer
            visible={pictureOpen}
            onClose={() => setPictureOpen(false)}
            rules={pictureRules ?? DEFAULT_PICTURE_RULES}
            // Include pictures already staged in this draft so one message can't exceed the allowance.
            spentBytes={(picturesSpentBytes ?? 0) + extractInlinePictures(draft).reduce((n, p) => n + p.weightBytes, 0)}
            onAdd={token => setDraft(d => `${d}${d && !/\s$/.test(d) ? ' ' : ''}${token} `)}
          />
        </>
      ) : (
        <Text style={s.joinHint}>
          {inviteOnly
            ? '🔒 Invite only — an admin must add you to this group.'
            : closed
              ? 'Request to join — an admin must approve you.'
              : 'Join this group to send messages.'}
        </Text>
      )}

      {/* Modals */}
      <AddMemberModal visible={addMemberOpen} onClose={() => setAddMemberOpen(false)} onAdd={(pk, a) => onAddMember?.(pk, a)} onGetPhonebook={onGetPhonebook} existingMembers={members} />
      {onEditGroup && (
        <EditChannelModal
          visible={editOpen}
          variant="group"
          noun={broadcast ? 'channel' : 'group'}
          showReactions={broadcast}
          initial={{name, about, closed, isPrivate, gradient, reactions: configuredReactions, seed: groupId}}
          isOwner={isOwner}
          onClose={() => setEditOpen(false)}
          onSave={v => {
            // Type/privacy are immutable — preserve the created closed/private/broadcast flags.
            onEditGroup({
              name: v.name,
              about: v.about,
              closed: v.closed,
              private: v.private,
              gradient: v.gradient,
              broadcast,
            });
            // Private-channel reactions ride the client settings doc (the relay drops them from 9002).
            if (broadcast) onSaveReactions?.(v.reactions);
          }}
          onDelete={onDelete}
        />
      )}

      {/* No.8: the ⤢ expand button opens the full WYSIWYG editor over the same draft. */}
      <ChannelEditorModal
        visible={editorOpen}
        onClose={() => setEditorOpen(false)}
        title={editingId ? 'Edit message' : name}
        editing={!!editingId}
        value={draft}
        allowVoice={allowVoice}
        pictureRules={pictureRules}
        picturesSpentBytes={picturesSpentBytes}
        onChangeDraft={v => { setDraft(v); if (!editingId) slot.persist(v); }}
        onSubmit={sendText}
        savedEmbeds={editorEmbeds}
        onRemoveEmbed={handleRemoveEmbed}
      />

      {/* Who reacted — long-press a reaction chip on a group-chat bubble. */}
      <Modal visible={!!reactorsSheet} transparent animationType="fade" onRequestClose={() => setReactorsSheet(null)}>
        <Pressable style={s.sheetBackdrop} onPress={() => setReactorsSheet(null)} />
        <View style={s.savedSheetWrap}>
          <View style={s.savedCard}>
            <View style={s.savedHeader}>
              <Text style={s.savedHeaderLabel}>WHO REACTED</Text>
              <Text style={s.savedHeaderCount}>{reactorsSheet?.reduce((n, t) => n + t.count, 0) ?? 0}</Text>
            </View>
            <ScrollView style={s.savedList}>
              {(reactorsSheet ?? []).flatMap(t =>
                t.pubkeys.map(pk => (
                  <View key={`${t.emoji}:${pk}`} style={s.reactorRow}>
                    <GradientAvatar gradient={getAuthorGradient?.(pk)} seed={npubFor(pk)} size={28} radius={14} />
                    <Text style={s.reactorName} numberOfLines={1}>{memberName(pk)}</Text>
                    <Text style={s.reactorEmoji}>{t.emoji}</Text>
                  </View>
                )),
              )}
            </ScrollView>
          </View>
          <Pressable style={s.savedDoneBtn} onPress={() => setReactorsSheet(null)}>
            <Text style={s.savedDoneText}>Done</Text>
          </Pressable>
        </View>
      </Modal>

      {/* SAVED · TAP TO EMBED sheet — the composer's 🔖 embed picker (parity with channels). */}
      <Modal visible={savedSheetOpen} transparent animationType="slide" onRequestClose={() => setSavedSheetOpen(false)}>
        <Pressable style={s.sheetBackdrop} onPress={() => setSavedSheetOpen(false)} />
        <View style={s.savedSheetWrap}>
          <View style={s.savedCard}>
            <View style={s.savedHeader}>
              <Text style={s.savedHeaderLabel}>SAVED · TAP TO EMBED</Text>
              <Text style={s.savedHeaderCount}>{savedEmbeds.length} saved</Text>
            </View>
            {savedEmbeds.length === 0 ? (
              <Text style={s.savedEmpty}>Nothing saved yet. Use a post's ⋯ → “Save to embed later”.</Text>
            ) : (
              <ScrollView style={s.savedList}>
                {savedEmbeds.map(it => {
                  // A SPACE embed renders as a channel-card row (label + name, no snippet —
                  // onLookupEvent resolves post ids, not space coordinates).
                  const isSpace = it.kind === 30311 || it.kind === 39000;
                  const summary = isSpace ? undefined : onLookupEvent?.(it.id);
                  const label = isSpace ? spaceEmbedLabel(it.kind!, it.private) : referencedLabel(it.kind);
                  const title = isSpace ? (it.name?.trim() || 'Saved space') : (summary?.name?.trim() || 'Saved post');
                  const snippet = isSpace ? '' : decodeNameHeader(summary?.content ?? '').text.replace(/\s+/g, ' ').trim();
                  return (
                    <View key={it.id} style={s.savedRow}>
                      <Pressable style={s.savedRowBody} onPress={() => embedSaved(it)}>
                        <Text style={s.savedRowLabel}>{label}</Text>
                        <Text style={s.savedRowTitle} numberOfLines={1}>{title}</Text>
                        {snippet ? <Text style={s.savedRowSnippet} numberOfLines={2}>{snippet}</Text> : null}
                      </Pressable>
                      <Pressable hitSlop={8} onPress={() => handleRemoveEmbed(it.id)}>
                        <Text style={s.savedRemove}>✕</Text>
                      </Pressable>
                    </View>
                  );
                })}
              </ScrollView>
            )}
          </View>
          <Pressable style={s.savedDoneBtn} onPress={() => setSavedSheetOpen(false)}>
            <Text style={s.savedDoneText}>Done</Text>
          </Pressable>
        </View>
      </Modal>
    </View>
  );
}

const s = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  back: {color: colors.accent, fontSize: 22, paddingRight: 4},
  pill: {borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: 6},
  join: {backgroundColor: colors.accent},
  pillText: {color: '#fff', fontWeight: weight.semibold, fontSize: typeScale.caption},
  pendingPanel: {backgroundColor: '#1b2233', marginHorizontal: space.md, borderRadius: radius.md, padding: space.sm, marginBottom: space.sm},
  pendingTitle: {color: colors.accent, fontSize: typeScale.caption, fontWeight: weight.bold, marginBottom: 4},
  memberRow: {flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: 6},
  avatar: {width: 24, height: 24, borderRadius: 12, flexShrink: 0},
  avatarXs: {width: 14, height: 14, borderRadius: 7, flexShrink: 0},
  memberId: {color: colors.textPrimary, fontSize: typeScale.label, flex: 1},
  adminBadgeSm: {color: colors.accent, fontSize: typeScale.micro, fontWeight: weight.bold},
  memberActions: {flexDirection: 'row', gap: 4, flexShrink: 0, flexWrap: 'wrap', justifyContent: 'flex-end'},
  promoteBtn: {backgroundColor: '#1a3a6b', borderRadius: radius.sm, paddingHorizontal: space.sm, paddingVertical: 3},
  promoteTxt: {color: colors.accent, fontSize: typeScale.micro, fontWeight: weight.bold},
  demoteBtn: {backgroundColor: '#2a2a2a', borderRadius: radius.sm, paddingHorizontal: space.sm, paddingVertical: 3},
  demoteTxt: {color: colors.textSecondary, fontSize: typeScale.micro, fontWeight: weight.bold},
  transferBtn: {backgroundColor: '#3a2a5a', borderRadius: radius.sm, paddingHorizontal: space.sm, paddingVertical: 3},
  transferTxt: {color: '#c4b5fd', fontSize: typeScale.micro, fontWeight: weight.bold},
  kickBtn: {backgroundColor: colors.danger, borderRadius: radius.sm, paddingHorizontal: space.sm, paddingVertical: 3},
  kickText: {color: '#fff', fontSize: typeScale.micro, fontWeight: weight.bold},
  approveBtn: {backgroundColor: colors.success, borderRadius: radius.sm, paddingHorizontal: space.sm, paddingVertical: 3},
  approveText: {color: '#fff', fontSize: typeScale.micro, fontWeight: weight.bold},
  denyBtn: {backgroundColor: '#2a2a2a', borderRadius: radius.sm, paddingHorizontal: space.sm, paddingVertical: 3},
  denyText: {color: colors.textSecondary, fontSize: typeScale.micro, fontWeight: weight.bold},
  addMemberBtn: {marginTop: space.sm, paddingVertical: 8, alignItems: 'center', borderTopWidth: 1, borderTopColor: colors.border},
  addMemberText: {color: colors.accent, fontSize: typeScale.label, fontWeight: weight.semibold},
  // Wraps the message list so the return-to-latest button floats bottom-right, above the composer.
  chatWrap: {flex: 1},
  chat: {flex: 1, paddingHorizontal: space.md},
  // ── Group info bottom sheet ──
  sheetBackdrop: {...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.6)'},
  infoSheet: {position: 'absolute', left: 0, right: 0, bottom: 0, maxHeight: '88%', backgroundColor: colors.bg, borderTopLeftRadius: 20, borderTopRightRadius: 20, paddingTop: 8},
  sheetHandle: {alignSelf: 'center', width: 40, height: 4, borderRadius: 2, backgroundColor: colors.borderLight, marginBottom: 4},
  sheetContent: {padding: 16, paddingBottom: space.xl, gap: 12},
  sheetHead: {alignItems: 'center', gap: 6, marginBottom: 4},
  sheetName: {color: colors.textPrimary, fontSize: 22, fontWeight: weight.bold, marginTop: 6},
  sheetSub: {color: colors.textMuted, fontSize: typeScale.label},
  sheetAbout: {color: colors.textSecondary, fontSize: typeScale.label, textAlign: 'center', marginTop: 4},
  memberCard: {backgroundColor: colors.surface, borderRadius: radius.lg, padding: 14, gap: 2},
  memberCardLabel: {color: colors.textMuted, fontSize: 11, fontWeight: weight.bold, letterSpacing: 0.8, marginBottom: 8},
  inviteHint: {color: colors.textMuted, fontSize: 11.5, lineHeight: 16, marginBottom: 10},
  inviteRow: {flexDirection: 'row', alignItems: 'center', gap: 8},
  inviteInput: {flex: 1, minWidth: 0, backgroundColor: colors.surfaceAlt, borderWidth: 1, borderColor: colors.borderLight, borderRadius: 9, paddingHorizontal: 12, paddingVertical: 9, color: colors.textPrimary, fontSize: 14, fontFamily: 'monospace'},
  inviteBtn: {backgroundColor: colors.accent, borderRadius: 9, paddingHorizontal: 14, paddingVertical: 10, flexShrink: 0},
  inviteBtnText: {color: colors.onAccent, fontSize: 13, fontWeight: weight.bold},
  copyInviteBtn: {marginTop: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surfaceAlt, borderWidth: 1, borderColor: colors.borderLight, borderRadius: 9, paddingVertical: 10},
  copyInviteText: {color: colors.textPrimary, fontSize: 13, fontWeight: weight.semibold},
  memberRow2: {flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8},
  memberText: {flex: 1, minWidth: 0},
  memberName: {color: colors.textPrimary, fontSize: typeScale.body, fontWeight: weight.semibold},
  memberNpub: {color: colors.link, fontSize: typeScale.caption, fontFamily: 'monospace', marginTop: 1},
  memberAdmin: {color: colors.accent, fontSize: typeScale.micro, fontWeight: weight.bold},
  memberYou: {color: colors.textMuted, fontSize: typeScale.caption},
  muteRow: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: colors.surface, borderRadius: radius.md, paddingHorizontal: 14, paddingVertical: 12},
  muteLabel: {color: colors.textPrimary, fontSize: typeScale.body},
  sheetEditBtn: {backgroundColor: colors.surface, borderRadius: radius.md, paddingVertical: 14, alignItems: 'center', borderWidth: 1, borderColor: colors.border},
  sheetEditText: {color: colors.textPrimary, fontSize: typeScale.body, fontWeight: weight.semibold},
  leaveBtn: {backgroundColor: colors.surface, borderRadius: radius.md, paddingVertical: 14, alignItems: 'center', borderWidth: 1, borderColor: colors.border},
  leaveBtnText: {color: colors.danger, fontSize: typeScale.body, fontWeight: weight.semibold},
  privateBanner: {flexDirection: 'row', alignItems: 'center', backgroundColor: colors.surfaceAlt, borderBottomWidth: 1, borderBottomColor: colors.border, paddingHorizontal: 16, paddingVertical: 9},
  privateBannerText: {color: colors.textSecondary, fontSize: 12.5, flex: 1},
  encBadge: {flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: colors.surface, borderRadius: radius.pill, paddingHorizontal: 8, paddingVertical: 3, borderWidth: 1, borderColor: colors.border},
  encBadgeText: {color: colors.accent, fontSize: typeScale.micro, fontWeight: weight.bold},
  editingBar: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 14, paddingVertical: 8, backgroundColor: colors.surfaceAlt, borderTopWidth: 1, borderTopColor: colors.border},
  editingText: {fontSize: 13, color: colors.textSecondary, fontWeight: weight.semibold},
  editingCancel: {fontSize: 13, color: colors.accent, fontWeight: weight.semibold},
  replyBar: {paddingHorizontal: 12, paddingTop: 8, paddingBottom: 2, backgroundColor: colors.surfaceAlt, borderTopWidth: 1, borderTopColor: colors.border},
  msg: {marginVertical: 4},
  // Reply rows (kept lightweight; the card/bubble visuals come from the shared primitives).
  msgHeader: {flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 8, marginLeft: 2},
  msgTime: {color: colors.textMuted, fontSize: typeScale.micro, marginLeft: 'auto'},
  reply: {marginTop: 6, marginLeft: space.md, paddingLeft: space.sm, borderLeftWidth: 2, borderLeftColor: colors.border},
  replyAuthor: {color: colors.textSecondary, fontSize: typeScale.micro},
  replyBody: {color: colors.textPrimary, fontSize: typeScale.label, lineHeight: 18},
  replyLink: {color: colors.accent, fontSize: typeScale.micro, fontWeight: weight.semibold, marginTop: 4},
  replyComposer: {flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 6},
  replyInput: {flex: 1, color: colors.textPrimary, backgroundColor: colors.surfaceHover, borderRadius: radius.sm, paddingHorizontal: space.sm, paddingVertical: 4, fontSize: typeScale.label},
  replySend: {backgroundColor: colors.accent, borderRadius: radius.sm, paddingHorizontal: space.sm, paddingVertical: 4},
  replySendText: {color: '#fff', fontSize: typeScale.micro, fontWeight: weight.bold},
  // ⋯ action sheet (broadcast admin gating) — two cards over a scrim, 16px radius.
  actionBackdrop: {...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.55)'},
  actionWrap: {position: 'absolute', left: 10, right: 10, bottom: 14},
  actionCard: {backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 16, overflow: 'hidden', marginBottom: 8},
  reactBarCard: {backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 16, paddingHorizontal: 12, paddingVertical: 10, marginBottom: 8},
  actionRow: {flexDirection: 'row', alignItems: 'center', gap: 13, paddingHorizontal: 18, paddingVertical: 15, borderBottomWidth: 1, borderBottomColor: colors.border},
  actionRowLast: {borderBottomWidth: 0},
  actionIcon: {fontSize: 16, width: 22, textAlign: 'center'},
  actionLabel: {fontSize: 16, color: colors.textPrimary},
  actionCancel: {backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 16, paddingVertical: 15, alignItems: 'center'},
  actionCancelText: {fontSize: 16, color: colors.accent, fontWeight: weight.semibold},
  reactBtn: {alignSelf: 'flex-start', marginTop: 6, paddingHorizontal: space.sm, paddingVertical: 3, borderRadius: radius.sm, backgroundColor: colors.surfaceHover},
  reactText: {color: colors.textSecondary, fontSize: typeScale.micro, fontWeight: weight.semibold},
  empty: {color: colors.textMuted, fontSize: typeScale.label, textAlign: 'center', padding: space.lg},
  joinHint: {color: colors.textMuted, fontSize: typeScale.label, textAlign: 'center', padding: space.md},
  overlay: {flex: 1, backgroundColor: 'rgba(0,0,0,0.7)', justifyContent: 'center', alignItems: 'center'},
  sheet: {backgroundColor: colors.surface, borderRadius: radius.lg, padding: space.lg, width: '88%'},
  sheetTitle: {color: colors.textPrimary, fontSize: typeScale.subheading, fontWeight: weight.bold, marginBottom: space.md},
  sheetInput: {color: colors.textPrimary, backgroundColor: colors.surfaceHover, borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: space.sm, fontSize: typeScale.body},
  sheetInputRow: {flexDirection: 'row', alignItems: 'center', gap: space.sm},
  sheetInputFlex: {flex: 1},
  pickBtn: {padding: space.sm, borderRadius: radius.md, backgroundColor: colors.surfaceHover, alignItems: 'center', justifyContent: 'center'},
  // Contact-picker sheet (phone book) — mirrors NewMessageScreen's search + avatar/name/npub rows.
  pickSearch: {flexDirection: 'row', alignItems: 'center', gap: space.sm, backgroundColor: colors.surfaceHover, borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: space.sm, marginTop: space.md},
  pickSearchIcon: {fontSize: 13, opacity: 0.7},
  pickSearchInput: {flex: 1, color: colors.textPrimary, fontSize: typeScale.body, padding: 0},
  pickList: {maxHeight: 320, marginTop: space.sm},
  pickRow: {flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.sm},
  pickRowBody: {flex: 1, minWidth: 0},
  pickName: {color: colors.textPrimary, fontSize: typeScale.body, fontWeight: weight.semibold},
  pickNpub: {color: colors.link, fontSize: typeScale.micro, fontFamily: 'monospace', marginTop: 1},
  pickEmpty: {color: colors.textMuted, fontSize: typeScale.label, textAlign: 'center', paddingVertical: space.lg},
  switchRow: {flexDirection: 'row', alignItems: 'center', marginTop: space.md, gap: space.sm},
  switchLabel: {color: colors.textPrimary, fontSize: typeScale.body, fontWeight: weight.semibold},
  switchHint: {color: colors.textMuted, fontSize: typeScale.caption, marginTop: 2},
  reactionBlock: {marginTop: space.md},
  reactionPicker: {marginTop: space.sm},
  gradRow: {flexDirection: 'row', alignItems: 'center', gap: space.sm, marginTop: space.md},
  gradChevron: {color: colors.textMuted, fontSize: 22, flexShrink: 0},
  gradEditor: {marginTop: space.md},
  gradEditorHeader: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: space.sm},
  gradDone: {color: colors.accent, fontSize: typeScale.caption, fontWeight: weight.bold},
  sheetBtns: {flexDirection: 'row', gap: space.sm, marginTop: space.lg},
  sheetCancel: {flex: 1, backgroundColor: colors.surfaceHover, borderRadius: radius.md, paddingVertical: 10, alignItems: 'center'},
  sheetCancelText: {color: colors.textSecondary, fontWeight: weight.semibold},
  sheetConfirm: {flex: 1, backgroundColor: colors.accent, borderRadius: radius.md, paddingVertical: 10, alignItems: 'center'},
  sheetConfirmText: {color: '#fff', fontWeight: weight.bold},
  deleteBtn: {marginTop: space.md, paddingVertical: 10, alignItems: 'center', borderRadius: radius.md, borderWidth: 1, borderColor: colors.danger},
  deleteText: {color: colors.danger, fontWeight: weight.bold},
  deleteConfirm: {marginTop: space.md, paddingVertical: 10, alignItems: 'center', borderRadius: radius.md, backgroundColor: colors.danger},
  deleteConfirmText: {color: '#fff', fontWeight: weight.bold, fontSize: typeScale.caption, textAlign: 'center'},
  // ── SAVED · TAP TO EMBED sheet (composer 🔖 picker), parity with ChannelView ──
  savedSheetWrap: {position: 'absolute', left: 10, right: 10, bottom: 14},
  savedCard: {maxHeight: '70%', backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 16, overflow: 'hidden', marginBottom: 8},
  savedHeader: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.border},
  savedHeaderLabel: {fontSize: 11, fontWeight: weight.bold, color: colors.textMuted, letterSpacing: 0.6},
  savedHeaderCount: {fontSize: typeScale.caption, color: colors.textMuted},
  savedEmpty: {color: colors.textMuted, fontSize: typeScale.label, padding: 18, textAlign: 'center'},
  savedList: {maxHeight: 360},
  savedRow: {flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.border},
  savedRowBody: {flex: 1, minWidth: 0},
  savedRowLabel: {fontSize: 10, fontWeight: weight.bold, color: colors.accent, letterSpacing: 0.4, marginBottom: 3},
  savedRowTitle: {fontSize: typeScale.label, color: colors.textPrimary, fontWeight: weight.semibold},
  savedRowSnippet: {fontSize: typeScale.caption, color: colors.textSecondary, marginTop: 2},
  savedRemove: {fontSize: 16, color: colors.textMuted, paddingHorizontal: 6},
  savedDoneBtn: {backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 16, paddingVertical: 15, alignItems: 'center'},
  savedDoneText: {fontSize: 16, color: colors.accent, fontWeight: weight.semibold},
  reactorRow: {flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingVertical: 9, borderBottomWidth: 1, borderBottomColor: colors.border},
  reactorName: {flex: 1, minWidth: 0, color: colors.textPrimary, fontSize: typeScale.body},
  reactorEmoji: {fontSize: 18},
});
