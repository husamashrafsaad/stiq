/**
 * GroupView — NIP-29 relay-managed group screen.
 *
 * Full membership + moderation: join/leave, kick, promote/demote, add member, edit metadata
 * (incl. private/closed), approve/deny pending join requests, owner delete + ownership transfer.
 * Chat is rich (timestamps + Markdown via RichText) and supports threaded replies (kind 12).
 * All authority is relay-enforced; this UI is a thin reflection of relay-enforced state.
 */
import React, {useMemo, useRef, useState} from 'react';
import {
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
import type {Event} from 'nostr-tools/pure';
import type {GroupMeta} from '../groups';
import type {PostInteractions} from '../interactions';
import type {GradientSpec} from '../../media/gradient';
import {gradientFromSeed} from '../../media/gradient';
import {RichText} from '../../feed/components/RichText';
import {colors, space, radius, type as typeScale, weight} from '../../ui/theme';
import {GradientAvatar} from '../../ui/GradientAvatar';
import {GradientMaker} from '../../ui/GradientMaker';
import {nip19} from 'nostr-tools';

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
  onEditGroup?: (meta: GroupMeta) => void;
  onApprove?: (pubkey: string) => void;
  onDeny?: (pubkey: string) => void;
  onDelete?: () => void;
  onTransfer?: (pubkey: string) => void;
  onPostChat: (text: string) => void;
  onReply?: (parentId: string, text: string) => void;
  /** Per-post interaction state for a broadcast-channel admin post (comments/reactions open?). */
  getMessageInteractions?: (messageId: string) => PostInteractions;
  /** Admin-only: open/close comments+reactions on a broadcast-channel post. */
  onSetMessageInteractions?: (messageId: string, perm: PostInteractions) => void;
  /** React to a broadcast-channel post (allowed when reactions are open, or for admins). */
  onReactToMessage?: (messageId: string, messagePubkey: string) => void;
  onBack: () => void;
}

function short(pubkey: string): string {
  return `${pubkey.slice(0, 8)}…${pubkey.slice(-4)}`;
}

function timeLabel(unixSec: number): string {
  const d = new Date(unixSec * 1000);
  const now = Date.now();
  const sameDay = new Date(now).toDateString() === d.toDateString();
  const hhmm = d.toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'});
  return sameDay ? hhmm : `${d.toLocaleDateString([], {month: 'short', day: 'numeric'})} ${hhmm}`;
}

/** A user's npub (gradient seed) from their hex pubkey; falls back to the hex on failure. */
function npubFor(pubkey: string): string {
  try {
    return nip19.npubEncode(pubkey);
  } catch {
    return pubkey;
  }
}

// ── Add-member modal ────────────────────────────────────────────────────────────────────────
function AddMemberModal({
  visible,
  onClose,
  onAdd,
}: {
  visible: boolean;
  onClose: () => void;
  onAdd: (pubkey: string, asAdmin: boolean) => void;
}): React.JSX.Element {
  const [pubkey, setPubkey] = useState('');
  const [asAdmin, setAsAdmin] = useState(false);
  const submit = (): void => {
    const pk = pubkey.trim();
    if (pk.length < 10) return;
    onAdd(pk, asAdmin);
    setPubkey('');
    setAsAdmin(false);
    onClose();
  };
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={s.overlay} onPress={onClose}>
        <Pressable style={s.sheet} onPress={e => e.stopPropagation()}>
          <Text style={s.sheetTitle}>Add member</Text>
          <TextInput
            style={s.sheetInput}
            value={pubkey}
            onChangeText={setPubkey}
            placeholder="Hex pubkey or npub…"
            placeholderTextColor={colors.textMuted}
            autoCapitalize="none"
            autoCorrect={false}
          />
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
  );
}

// ── Edit-group modal (name/about/closed/private + owner delete) ────────────────────────────────
function EditGroupModal({
  visible,
  initial,
  isOwner,
  onClose,
  onSave,
  onDelete,
}: {
  visible: boolean;
  initial: {name: string; about?: string; closed?: boolean; isPrivate?: boolean; gradient?: GradientSpec; seed: string};
  isOwner?: boolean;
  onClose: () => void;
  onSave: (meta: GroupMeta) => void;
  onDelete?: () => void;
}): React.JSX.Element {
  const [name, setName] = useState(initial.name);
  const [about, setAbout] = useState(initial.about ?? '');
  const [closed, setClosed] = useState(initial.closed ?? false);
  const [isPrivate, setIsPrivate] = useState(initial.isPrivate ?? false);
  const [grad, setGrad] = useState<GradientSpec>(initial.gradient ?? gradientFromSeed(initial.seed));
  const [gradOpen, setGradOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const save = (): void => {
    if (!name.trim()) return;
    onSave({name: name.trim(), about: about.trim() || undefined, closed, private: isPrivate, gradient: grad});
    onClose();
  };
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={s.overlay} onPress={onClose}>
        <Pressable style={s.sheet} onPress={e => e.stopPropagation()}>
          <Text style={s.sheetTitle}>Edit group</Text>
          <TextInput style={s.sheetInput} value={name} onChangeText={setName} placeholder="Group name" placeholderTextColor={colors.textMuted} />
          <TextInput style={[s.sheetInput, {marginTop: 8}]} value={about} onChangeText={setAbout} placeholder="About (optional)" placeholderTextColor={colors.textMuted} />
          <View style={s.switchRow}>
            <View style={{flex: 1}}>
              <Text style={s.switchLabel}>Closed group</Text>
              <Text style={s.switchHint}>{closed ? 'Joins need admin approval' : 'Anyone can join'}</Text>
            </View>
            <Switch value={closed} onValueChange={setClosed} />
          </View>
          <View style={s.switchRow}>
            <View style={{flex: 1}}>
              <Text style={s.switchLabel}>Private group</Text>
              <Text style={s.switchHint}>{isPrivate ? 'Only members can read' : 'Anyone can read'}</Text>
            </View>
            <Switch value={isPrivate} onValueChange={setIsPrivate} accessibilityLabel="edit-private-toggle" />
          </View>

          {/* Identity gradient editor (mirrors ProfileScreen) */}
          {gradOpen ? (
            <View style={s.gradEditor}>
              <View style={s.gradEditorHeader}>
                <Text style={s.switchLabel}>Identity gradient</Text>
                <Pressable hitSlop={8} onPress={() => setGradOpen(false)} accessibilityLabel="gradient-done">
                  <Text style={s.gradDone}>Done</Text>
                </Pressable>
              </View>
              <ScrollView style={{maxHeight: 360}} nestedScrollEnabled>
                <GradientMaker value={grad} onChange={setGrad} previewSize={96} />
              </ScrollView>
            </View>
          ) : (
            <Pressable style={s.gradRow} onPress={() => setGradOpen(true)} accessibilityLabel="edit-gradient">
              <GradientAvatar gradient={grad} size={36} radius={radius.md} />
              <View style={{flex: 1}}>
                <Text style={s.switchLabel}>Identity gradient</Text>
                <Text style={s.switchHint}>Tap to edit how the community recognizes this group</Text>
              </View>
              <Text style={s.gradChevron}>›</Text>
            </Pressable>
          )}

          <View style={s.sheetBtns}>
            <Pressable style={s.sheetCancel} onPress={onClose}>
              <Text style={s.sheetCancelText}>Cancel</Text>
            </Pressable>
            <Pressable style={s.sheetConfirm} onPress={save}>
              <Text style={s.sheetConfirmText}>Save</Text>
            </Pressable>
          </View>
          {isOwner && onDelete && (
            confirmDelete ? (
              <Pressable
                style={s.deleteConfirm}
                onPress={() => { onDelete(); onClose(); }}
                accessibilityLabel="confirm-delete-group">
                <Text style={s.deleteConfirmText}>Tap again to permanently delete this group</Text>
              </Pressable>
            ) : (
              <Pressable style={s.deleteBtn} onPress={() => setConfirmDelete(true)} accessibilityLabel="delete-group">
                <Text style={s.deleteText}>Delete group</Text>
              </Pressable>
            )
          )}
        </Pressable>
      </Pressable>
    </Modal>
  );
}

// ── A single chat message + its threaded replies ──────────────────────────────────────────────
function MessageItem({
  item,
  replies,
  adminSet,
  currentUserPubkey,
  canReply,
  onReply,
  broadcast = false,
  isAdmin = false,
  interactions,
  onSetInteractions,
  onReact,
}: {
  item: Event;
  replies: Event[];
  adminSet: Set<string>;
  currentUserPubkey?: string;
  canReply: boolean;
  onReply?: (parentId: string, text: string) => void;
  /** Broadcast-channel mode: enables per-post interaction gating UI. */
  broadcast?: boolean;
  isAdmin?: boolean;
  /** Current open/closed state of this post's comments+reactions (broadcast only). */
  interactions?: PostInteractions;
  /** Admin-only toggle of this post's interactions (broadcast only). */
  onSetInteractions?: (perm: PostInteractions) => void;
  /** React to this post (broadcast only). */
  onReact?: () => void;
}): React.JSX.Element {
  const [replying, setReplying] = useState(false);
  const [draft, setDraft] = useState('');
  const send = (): void => {
    const text = draft.trim();
    if (!text || !onReply) return;
    onReply(item.id, text);
    setDraft('');
    setReplying(false);
  };
  const author = (pk: string): string => (pk === currentUserPubkey ? 'You' : short(pk));

  // Broadcast gating: per-post comments/reactions. Non-broadcast keeps prior behavior.
  const it = interactions ?? {comments: false, reactions: false};
  const replyAllowed = broadcast ? (it.comments || isAdmin) && canReply : canReply;
  const reactAllowed = broadcast ? it.reactions || isAdmin : false;

  return (
    <View style={s.msg}>
      <View style={s.msgHeader}>
        <GradientAvatar seed={npubFor(item.pubkey)} size={18} style={s.avatarSm} />
        <Text style={s.msgAuthor}>{author(item.pubkey)}</Text>
        {adminSet.has(item.pubkey) && <Text style={s.adminBadgeSm}>ADMIN</Text>}
        <Text style={s.msgTime}>{timeLabel(item.created_at)}</Text>
      </View>
      <RichText content={item.content} style={s.msgBody} />

      {/* Broadcast: admin per-post interaction toggles */}
      {broadcast && isAdmin && onSetInteractions && (
        <View style={s.gateRow}>
          <Pressable
            style={[s.gateChip, it.comments && s.gateChipOn]}
            onPress={() => onSetInteractions({...it, comments: !it.comments})}
            accessibilityLabel={`toggle-comments-${item.id}`}>
            <Text style={[s.gateChipText, it.comments && s.gateChipTextOn]}>
              {it.comments ? 'Comments On' : 'Comments Off'}
            </Text>
          </Pressable>
          <Pressable
            style={[s.gateChip, it.reactions && s.gateChipOn]}
            onPress={() => onSetInteractions({...it, reactions: !it.reactions})}
            accessibilityLabel={`toggle-reactions-${item.id}`}>
            <Text style={[s.gateChipText, it.reactions && s.gateChipTextOn]}>
              {it.reactions ? 'Reactions On' : 'Reactions Off'}
            </Text>
          </Pressable>
        </View>
      )}

      {/* Broadcast: reaction button (open posts, or any post for admins) */}
      {reactAllowed && onReact && (
        <Pressable style={s.reactBtn} onPress={onReact} accessibilityLabel={`react-${item.id}`}>
          <Text style={s.reactText}>♥ React</Text>
        </Pressable>
      )}

      {replies.map(r => (
        <View key={r.id} style={s.reply}>
          <View style={s.msgHeader}>
            <GradientAvatar seed={npubFor(r.pubkey)} size={14} style={s.avatarXs} />
            <Text style={s.replyAuthor}>{author(r.pubkey)}</Text>
            <Text style={s.msgTime}>{timeLabel(r.created_at)}</Text>
          </View>
          <RichText content={r.content} style={s.replyBody} />
        </View>
      ))}

      {replyAllowed && onReply && (
        replying ? (
          <View style={s.replyComposer}>
            <TextInput
              style={s.replyInput}
              value={draft}
              onChangeText={setDraft}
              placeholder="Reply…"
              placeholderTextColor={colors.textMuted}
              autoFocus
              accessibilityLabel={`reply-input-${item.id}`}
            />
            <Pressable style={s.replySend} onPress={send} accessibilityLabel={`reply-send-${item.id}`}>
              <Text style={s.replySendText}>Send</Text>
            </Pressable>
          </View>
        ) : (
          <Pressable onPress={() => setReplying(true)} accessibilityLabel={`reply-${item.id}`}>
            <Text style={s.replyLink}>Reply</Text>
          </Pressable>
        )
      )}
    </View>
  );
}

// ── main component ────────────────────────────────────────────────────────────────────────────
export function GroupView(props: GroupViewProps): React.JSX.Element {
  const {
    groupId, name, about, closed, isPrivate, gradient, broadcast = false, members, admins,
    pending = [], messages, repliesByParent, currentUserPubkey, isMember, isAdmin, isOwner,
    onJoin, onLeave, onKick, onAddMember, onEditGroup, onApprove, onDeny, onDelete, onTransfer,
    onPostChat, onReply, getMessageInteractions, onSetMessageInteractions, onReactToMessage, onBack,
  } = props;
  const [draft, setDraft] = useState('');
  const [showMembers, setShowMembers] = useState(false);
  const [addMemberOpen, setAddMemberOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const listRef = useRef<FlatList<Event>>(null);

  const adminSet = useMemo(() => new Set(admins), [admins]);

  const send = (): void => {
    const text = draft.trim();
    if (!text) return;
    onPostChat(text);
    setDraft('');
  };

  return (
    <View style={s.root}>
      {/* Header */}
      <View style={s.header}>
        <Pressable onPress={onBack} hitSlop={8} accessibilityLabel="group-back">
          <Text style={s.back}>←</Text>
        </Pressable>
        <GradientAvatar gradient={gradient} seed={groupId} size={32} radius={radius.md} style={s.headerAvatar} />
        <View style={{flex: 1}}>
          <Text style={s.name} numberOfLines={1}>{name}</Text>
          {broadcast && <Text style={s.broadcastLabel}>Broadcast channel</Text>}
          <Pressable onPress={() => setShowMembers(v => !v)} accessibilityLabel="toggle-members">
            <Text style={s.sub}>
              {members.length} member{members.length === 1 ? '' : 's'}
              {closed ? ' · closed' : ' · open'}{isPrivate ? ' · private' : ''} · {showMembers ? 'hide' : 'show'}
            </Text>
          </Pressable>
        </View>
        {isAdmin && onEditGroup && (
          <Pressable style={s.editBtn} onPress={() => setEditOpen(true)} accessibilityLabel="edit-group">
            <Text style={s.editBtnText}>Edit</Text>
          </Pressable>
        )}
        {isMember ? (
          <Pressable style={[s.pill, s.leave]} onPress={onLeave} accessibilityLabel="leave-group">
            <Text style={s.pillText}>Leave</Text>
          </Pressable>
        ) : (
          <Pressable style={[s.pill, s.join]} onPress={onJoin} accessibilityLabel="join-group">
            <Text style={s.pillText}>{closed ? 'Request' : 'Join'}</Text>
          </Pressable>
        )}
      </View>

      {about ? <Text style={s.about}>{about}</Text> : null}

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

      {/* Member list (expandable) */}
      {showMembers && (
        <View style={s.memberPanel}>
          <ScrollView style={{maxHeight: 260}} nestedScrollEnabled>
            {members.map(pk => {
              const isThisAdmin = adminSet.has(pk);
              const isMe = pk === currentUserPubkey;
              return (
                <View key={pk} style={s.memberRow}>
                  <GradientAvatar seed={npubFor(pk)} size={24} style={s.avatar} />
                  <Text style={s.memberId} numberOfLines={1}>{isMe ? 'You' : short(pk)}</Text>
                  {isThisAdmin && <Text style={s.adminBadge}>ADMIN</Text>}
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
                          <Text style={s.transferTxt}>Make owner</Text>
                        </Pressable>
                      )}
                      <Pressable style={s.kickBtn} onPress={() => onKick(pk)} accessibilityLabel={`kick-${pk}`}>
                        <Text style={s.kickText}>Kick</Text>
                      </Pressable>
                    </View>
                  )}
                </View>
              );
            })}
            {members.length === 0 && <Text style={s.empty}>No members loaded yet.</Text>}
          </ScrollView>
          {isAdmin && onAddMember && (
            <Pressable style={s.addMemberBtn} onPress={() => setAddMemberOpen(true)} accessibilityLabel="add-member">
              <Text style={s.addMemberText}>+ Add member by pubkey</Text>
            </Pressable>
          )}
        </View>
      )}

      {/* Chat */}
      <FlatList
        ref={listRef}
        style={s.chat}
        data={messages}
        keyExtractor={m => m.id}
        onContentSizeChange={() => listRef.current?.scrollToEnd({animated: false})}
        ListEmptyComponent={<Text style={s.empty}>No messages yet.</Text>}
        renderItem={({item}) => (
          <MessageItem
            item={item}
            replies={repliesByParent?.get(item.id) ?? []}
            adminSet={adminSet}
            currentUserPubkey={currentUserPubkey}
            canReply={isMember}
            onReply={onReply}
            broadcast={broadcast}
            isAdmin={isAdmin}
            interactions={broadcast ? getMessageInteractions?.(item.id) : undefined}
            onSetInteractions={
              broadcast && onSetMessageInteractions
                ? perm => onSetMessageInteractions(item.id, perm)
                : undefined
            }
            onReact={
              broadcast && onReactToMessage
                ? () => onReactToMessage(item.id, item.pubkey)
                : undefined
            }
          />
        )}
      />

      {/* Composer — only members may post (relay enforces this too). In a broadcast channel,
          only admins post top-level; everyone else is a read-only audience. */}
      {broadcast && !isAdmin ? (
        <Text style={s.joinHint}>
          {isMember
            ? 'Audience — only admins can post here.'
            : (closed ? 'Request to join — an admin must approve you.' : 'Join to follow this broadcast channel.')}
        </Text>
      ) : isMember ? (
        <View style={s.composer}>
          <TextInput
            style={s.composerInput}
            value={draft}
            onChangeText={setDraft}
            placeholder="Message"
            placeholderTextColor={colors.textMuted}
            multiline
            blurOnSubmit={false}
            accessibilityLabel="group-composer"
          />
          <Pressable style={s.sendBtn} onPress={send} accessibilityLabel="group-send">
            <Text style={s.sendText}>Send</Text>
          </Pressable>
        </View>
      ) : (
        <Text style={s.joinHint}>
          {closed ? 'Request to join — an admin must approve you.' : 'Join this group to send messages.'}
        </Text>
      )}

      {/* Modals */}
      <AddMemberModal visible={addMemberOpen} onClose={() => setAddMemberOpen(false)} onAdd={(pk, a) => onAddMember?.(pk, a)} />
      {onEditGroup && (
        <EditGroupModal
          visible={editOpen}
          initial={{name, about, closed, isPrivate, gradient, seed: groupId}}
          isOwner={isOwner}
          onClose={() => setEditOpen(false)}
          onSave={onEditGroup}
          onDelete={onDelete}
        />
      )}
    </View>
  );
}

const s = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  header: {flexDirection: 'row', alignItems: 'center', gap: space.sm, padding: space.md},
  back: {color: colors.textPrimary, fontSize: 22, paddingRight: 4},
  headerAvatar: {flexShrink: 0},
  name: {color: colors.textPrimary, fontSize: typeScale.subheading, fontWeight: weight.bold},
  broadcastLabel: {color: colors.accent, fontSize: typeScale.micro, fontWeight: weight.bold, letterSpacing: 0.4, marginTop: 1},
  sub: {color: colors.textSecondary, fontSize: typeScale.caption, marginTop: 2},
  editBtn: {backgroundColor: colors.surfaceHover, borderRadius: radius.sm, paddingHorizontal: space.sm, paddingVertical: 4, marginRight: 4},
  editBtnText: {color: colors.textSecondary, fontSize: typeScale.caption, fontWeight: weight.semibold},
  pill: {borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: 6},
  join: {backgroundColor: colors.accent},
  leave: {backgroundColor: colors.surfaceHover},
  pillText: {color: '#fff', fontWeight: weight.semibold, fontSize: typeScale.caption},
  about: {color: colors.textSecondary, fontSize: typeScale.label, paddingHorizontal: space.md, paddingBottom: space.sm},
  pendingPanel: {backgroundColor: '#1b2233', marginHorizontal: space.md, borderRadius: radius.md, padding: space.sm, marginBottom: space.sm},
  pendingTitle: {color: colors.accent, fontSize: typeScale.caption, fontWeight: weight.bold, marginBottom: 4},
  memberPanel: {backgroundColor: colors.surface, marginHorizontal: space.md, borderRadius: radius.md, padding: space.sm, marginBottom: space.sm},
  memberRow: {flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: 6},
  avatar: {width: 24, height: 24, borderRadius: 12, flexShrink: 0},
  avatarSm: {width: 18, height: 18, borderRadius: 9, flexShrink: 0},
  avatarXs: {width: 14, height: 14, borderRadius: 7, flexShrink: 0},
  memberId: {color: colors.textPrimary, fontSize: typeScale.label, flex: 1},
  adminBadge: {color: colors.accent, fontSize: typeScale.micro, fontWeight: weight.bold, borderWidth: 1, borderColor: colors.accent, borderRadius: radius.sm, paddingHorizontal: 4, paddingVertical: 1, flexShrink: 0},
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
  chat: {flex: 1, paddingHorizontal: space.md},
  msg: {backgroundColor: colors.surface, borderRadius: radius.md, padding: space.sm, marginVertical: 3, borderWidth: 1, borderColor: colors.border},
  msgHeader: {flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 3},
  msgAuthor: {color: colors.textSecondary, fontSize: typeScale.caption},
  msgTime: {color: colors.textMuted, fontSize: typeScale.micro, marginLeft: 'auto'},
  msgBody: {color: colors.textPrimary, fontSize: typeScale.body, lineHeight: 20},
  reply: {marginTop: 6, marginLeft: space.md, paddingLeft: space.sm, borderLeftWidth: 2, borderLeftColor: colors.border},
  replyAuthor: {color: colors.textSecondary, fontSize: typeScale.micro},
  replyBody: {color: colors.textPrimary, fontSize: typeScale.label, lineHeight: 18},
  replyLink: {color: colors.accent, fontSize: typeScale.micro, fontWeight: weight.semibold, marginTop: 4},
  replyComposer: {flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 6},
  replyInput: {flex: 1, color: colors.textPrimary, backgroundColor: colors.surfaceHover, borderRadius: radius.sm, paddingHorizontal: space.sm, paddingVertical: 4, fontSize: typeScale.label},
  replySend: {backgroundColor: colors.accent, borderRadius: radius.sm, paddingHorizontal: space.sm, paddingVertical: 4},
  replySendText: {color: '#fff', fontSize: typeScale.micro, fontWeight: weight.bold},
  gateRow: {flexDirection: 'row', gap: space.sm, marginTop: 6},
  gateChip: {borderWidth: 1, borderColor: colors.border, borderRadius: radius.pill, paddingHorizontal: space.sm, paddingVertical: 3},
  gateChipOn: {borderColor: colors.accent, backgroundColor: colors.accentSoft},
  gateChipText: {color: colors.textMuted, fontSize: typeScale.micro, fontWeight: weight.semibold},
  gateChipTextOn: {color: colors.accent},
  reactBtn: {alignSelf: 'flex-start', marginTop: 6, paddingHorizontal: space.sm, paddingVertical: 3, borderRadius: radius.sm, backgroundColor: colors.surfaceHover},
  reactText: {color: colors.textSecondary, fontSize: typeScale.micro, fontWeight: weight.semibold},
  empty: {color: colors.textMuted, fontSize: typeScale.label, textAlign: 'center', padding: space.lg},
  composer: {flexDirection: 'row', alignItems: 'flex-end', gap: space.sm, padding: space.md},
  composerInput: {flex: 1, color: colors.textPrimary, backgroundColor: colors.surface, borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: space.sm, maxHeight: 120},
  sendBtn: {backgroundColor: colors.accent, borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: space.sm},
  sendText: {color: '#fff', fontWeight: weight.semibold},
  joinHint: {color: colors.textMuted, fontSize: typeScale.label, textAlign: 'center', padding: space.md},
  overlay: {flex: 1, backgroundColor: 'rgba(0,0,0,0.7)', justifyContent: 'center', alignItems: 'center'},
  sheet: {backgroundColor: colors.surface, borderRadius: radius.lg, padding: space.lg, width: '88%'},
  sheetTitle: {color: colors.textPrimary, fontSize: typeScale.subheading, fontWeight: weight.bold, marginBottom: space.md},
  sheetInput: {color: colors.textPrimary, backgroundColor: colors.surfaceHover, borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: space.sm, fontSize: typeScale.body},
  switchRow: {flexDirection: 'row', alignItems: 'center', marginTop: space.md, gap: space.sm},
  switchLabel: {color: colors.textPrimary, fontSize: typeScale.body, fontWeight: weight.semibold},
  switchHint: {color: colors.textMuted, fontSize: typeScale.caption, marginTop: 2},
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
});
