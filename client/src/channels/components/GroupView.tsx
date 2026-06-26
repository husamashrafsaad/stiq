/**
 * GroupView — NIP-29 relay-managed group screen.
 *
 * Full member management: join/leave, kick (remove from group), promote to admin,
 * demote admin to member, add member by pubkey, and edit group metadata/access. All
 * enforcement is relay-side; the UI submits management events and the relay either
 * accepts or rejects them.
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
import {colors, space, radius, type as typeScale, weight} from '../../ui/theme';

export interface GroupViewProps {
  groupId: string;
  name: string;
  about?: string;
  closed?: boolean;
  members: string[];
  admins: string[];
  messages: Event[]; // kind-9 group chat, oldest first
  currentUserPubkey?: string;
  isMember: boolean;
  isAdmin: boolean;
  onJoin: () => void;
  onLeave: () => void;
  /** Remove a member from the group entirely (kind 9001). */
  onKick: (pubkey: string) => void;
  /** Add a user by pubkey, or promote an existing member to admin (kind 9000). */
  onAddMember?: (pubkey: string, asAdmin: boolean) => void;
  /** Edit group name/about/access mode (kind 9002). */
  onEditGroup?: (meta: GroupMeta) => void;
  onPostChat: (text: string) => void;
  onBack: () => void;
}

function short(pubkey: string): string {
  return `${pubkey.slice(0, 8)}…${pubkey.slice(-4)}`;
}

const AVATAR_COLORS = ['#3b82f6', '#8b5cf6', '#ec4899', '#f59e0b', '#10b981', '#06b6d4', '#ef4444'];
function pubkeyColor(pubkey: string): string {
  let hash = 0;
  for (let i = 0; i < pubkey.length; i++) hash = (hash * 31 + pubkey.charCodeAt(i)) | 0;
  return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length] as string;
}

// ── sub-components ────────────────────────────────────────────────────────────────────────────

interface AddMemberModalProps {
  visible: boolean;
  onClose: () => void;
  onAdd: (pubkey: string, asAdmin: boolean) => void;
}

function AddMemberModal({visible, onClose, onAdd}: AddMemberModalProps): React.JSX.Element {
  const [pubkey, setPubkey] = useState('');
  const [asAdmin, setAsAdmin] = useState(false);

  const submit = (): void => {
    const pk = pubkey.trim();
    if (pk.length < 10) return; // rudimentary guard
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

interface EditGroupModalProps {
  visible: boolean;
  initial: {name: string; about?: string; closed?: boolean};
  onClose: () => void;
  onSave: (meta: GroupMeta) => void;
}

function EditGroupModal({visible, initial, onClose, onSave}: EditGroupModalProps): React.JSX.Element {
  const [name, setName] = useState(initial.name);
  const [about, setAbout] = useState(initial.about ?? '');
  const [closed, setClosed] = useState(initial.closed ?? false);

  // Reset when opened with new values.
  const save = (): void => {
    if (!name.trim()) return;
    onSave({name: name.trim(), about: about.trim() || undefined, closed});
    onClose();
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={s.overlay} onPress={onClose}>
        <Pressable style={s.sheet} onPress={e => e.stopPropagation()}>
          <Text style={s.sheetTitle}>Edit group</Text>
          <TextInput
            style={s.sheetInput}
            value={name}
            onChangeText={setName}
            placeholder="Group name"
            placeholderTextColor={colors.textMuted}
          />
          <TextInput
            style={[s.sheetInput, {marginTop: 8}]}
            value={about}
            onChangeText={setAbout}
            placeholder="About (optional)"
            placeholderTextColor={colors.textMuted}
          />
          <View style={s.switchRow}>
            <View style={{flex: 1}}>
              <Text style={s.switchLabel}>Closed group</Text>
              <Text style={s.switchHint}>{closed ? 'Joins need admin approval' : 'Anyone can join freely'}</Text>
            </View>
            <Switch value={closed} onValueChange={setClosed} />
          </View>
          <View style={s.sheetBtns}>
            <Pressable style={s.sheetCancel} onPress={onClose}>
              <Text style={s.sheetCancelText}>Cancel</Text>
            </Pressable>
            <Pressable style={s.sheetConfirm} onPress={save}>
              <Text style={s.sheetConfirmText}>Save</Text>
            </Pressable>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

// ── main component ────────────────────────────────────────────────────────────────────────────

export function GroupView(props: GroupViewProps): React.JSX.Element {
  const {
    groupId: _groupId, name, about, closed, members, admins, messages, currentUserPubkey,
    isMember, isAdmin, onJoin, onLeave, onKick, onAddMember, onEditGroup, onPostChat, onBack,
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
      {/* ── Header ── */}
      <View style={s.header}>
        <Pressable onPress={onBack} hitSlop={8} accessibilityLabel="group-back">
          <Text style={s.back}>←</Text>
        </Pressable>
        <View style={{flex: 1}}>
          <Text style={s.name} numberOfLines={1}>{name}</Text>
          <Pressable onPress={() => setShowMembers(v => !v)} accessibilityLabel="toggle-members">
            <Text style={s.sub}>
              {members.length} member{members.length === 1 ? '' : 's'}
              {closed ? ' · closed' : ' · open'} · {showMembers ? 'hide' : 'show'}
            </Text>
          </Pressable>
        </View>
        {isAdmin && onEditGroup && (
          <Pressable
            style={s.editBtn}
            onPress={() => setEditOpen(true)}
            accessibilityLabel="edit-group">
            <Text style={s.editBtnText}>Edit</Text>
          </Pressable>
        )}
        {isMember ? (
          <Pressable style={[s.pill, s.leave]} onPress={onLeave} accessibilityLabel="leave-group">
            <Text style={s.pillText}>Leave</Text>
          </Pressable>
        ) : (
          <Pressable style={[s.pill, s.join]} onPress={onJoin} accessibilityLabel="join-group">
            <Text style={s.pillText}>Join</Text>
          </Pressable>
        )}
      </View>

      {about ? <Text style={s.about}>{about}</Text> : null}

      {/* ── Member panel (expandable) ── */}
      {showMembers && (
        <View style={s.memberPanel}>
          <ScrollView style={{maxHeight: 260}} nestedScrollEnabled>
            {members.map(pk => {
              const isThisAdmin = adminSet.has(pk);
              const isMe = pk === currentUserPubkey;
              return (
                <View key={pk} style={s.memberRow}>
                  <View style={[s.avatar, {backgroundColor: pubkeyColor(pk)}]} />
                  <Text style={s.memberId} numberOfLines={1}>
                    {isMe ? 'You' : short(pk)}
                  </Text>
                  {isThisAdmin && <Text style={s.adminBadge}>ADMIN</Text>}
                  {isAdmin && !isMe && (
                    <View style={s.memberActions}>
                      {/* Promote: shown for non-admin members when viewer is admin */}
                      {!isThisAdmin && onAddMember && (
                        <Pressable
                          style={s.promoteBtn}
                          onPress={() => onAddMember(pk, true)}
                          accessibilityLabel={`promote-${pk}`}>
                          <Text style={s.promoteTxt}>Promote</Text>
                        </Pressable>
                      )}
                      {/* Demote: shown for admin members when viewer is admin (relay protects owner) */}
                      {isThisAdmin && onAddMember && (
                        <Pressable
                          style={s.demoteBtn}
                          onPress={() => onAddMember(pk, false)}
                          accessibilityLabel={`demote-${pk}`}>
                          <Text style={s.demoteTxt}>Demote</Text>
                        </Pressable>
                      )}
                      {/* Kick: always available to admins for non-self members */}
                      <Pressable
                        style={s.kickBtn}
                        onPress={() => onKick(pk)}
                        accessibilityLabel={`kick-${pk}`}>
                        <Text style={s.kickText}>Kick</Text>
                      </Pressable>
                    </View>
                  )}
                </View>
              );
            })}
            {members.length === 0 && <Text style={s.empty}>No members loaded yet.</Text>}
          </ScrollView>

          {/* Add member button — admin only */}
          {isAdmin && onAddMember && (
            <Pressable
              style={s.addMemberBtn}
              onPress={() => setAddMemberOpen(true)}
              accessibilityLabel="add-member">
              <Text style={s.addMemberText}>+ Add member by pubkey</Text>
            </Pressable>
          )}
        </View>
      )}

      {/* ── Chat ── */}
      <FlatList
        ref={listRef}
        style={s.chat}
        data={messages}
        keyExtractor={m => m.id}
        onContentSizeChange={() => listRef.current?.scrollToEnd({animated: false})}
        ListEmptyComponent={<Text style={s.empty}>No messages yet.</Text>}
        renderItem={({item}) => (
          <View style={s.msg}>
            <View style={s.msgHeader}>
              <View style={[s.avatarSm, {backgroundColor: pubkeyColor(item.pubkey)}]} />
              <Text style={s.msgAuthor}>
                {item.pubkey === currentUserPubkey ? 'You' : short(item.pubkey)}
              </Text>
              {adminSet.has(item.pubkey) && <Text style={s.adminBadgeSm}>ADMIN</Text>}
            </View>
            <Text style={s.msgBody}>{item.content}</Text>
          </View>
        )}
      />

      {/* ── Composer — only members may post (relay enforces this too) ── */}
      {isMember ? (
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
        <Text style={s.joinHint}>Join this group to send messages.</Text>
      )}

      {/* ── Modals ── */}
      <AddMemberModal
        visible={addMemberOpen}
        onClose={() => setAddMemberOpen(false)}
        onAdd={(pk, asAdmin) => onAddMember?.(pk, asAdmin)}
      />
      {onEditGroup && (
        <EditGroupModal
          visible={editOpen}
          initial={{name, about, closed}}
          onClose={() => setEditOpen(false)}
          onSave={onEditGroup}
        />
      )}
    </View>
  );
}

const s = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  header: {flexDirection: 'row', alignItems: 'center', gap: space.sm, padding: space.md},
  back: {color: colors.textPrimary, fontSize: 22, paddingRight: 4},
  name: {color: colors.textPrimary, fontSize: typeScale.subheading, fontWeight: weight.bold},
  sub: {color: colors.textSecondary, fontSize: typeScale.caption, marginTop: 2},
  editBtn: {
    backgroundColor: colors.surfaceHover, borderRadius: radius.sm,
    paddingHorizontal: space.sm, paddingVertical: 4, marginRight: 4,
  },
  editBtnText: {color: colors.textSecondary, fontSize: typeScale.caption, fontWeight: weight.semibold},
  pill: {borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: 6},
  join: {backgroundColor: colors.accent},
  leave: {backgroundColor: colors.surfaceHover},
  pillText: {color: '#fff', fontWeight: weight.semibold, fontSize: typeScale.caption},
  about: {color: colors.textSecondary, fontSize: typeScale.label, paddingHorizontal: space.md, paddingBottom: space.sm},
  memberPanel: {
    backgroundColor: colors.surface,
    marginHorizontal: space.md,
    borderRadius: radius.md,
    padding: space.sm,
    marginBottom: space.sm,
  },
  memberRow: {flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: 6},
  avatar: {width: 24, height: 24, borderRadius: 12, flexShrink: 0},
  avatarSm: {width: 18, height: 18, borderRadius: 9, flexShrink: 0},
  memberId: {color: colors.textPrimary, fontSize: typeScale.label, flex: 1},
  adminBadge: {
    color: colors.accent, fontSize: typeScale.micro, fontWeight: weight.bold,
    borderWidth: 1, borderColor: colors.accent, borderRadius: radius.sm,
    paddingHorizontal: 4, paddingVertical: 1, flexShrink: 0,
  },
  adminBadgeSm: {color: colors.accent, fontSize: typeScale.micro, fontWeight: weight.bold},
  memberActions: {flexDirection: 'row', gap: 4, flexShrink: 0},
  promoteBtn: {
    backgroundColor: '#1a3a6b', borderRadius: radius.sm,
    paddingHorizontal: space.sm, paddingVertical: 3,
  },
  promoteTxt: {color: colors.accent, fontSize: typeScale.micro, fontWeight: weight.bold},
  demoteBtn: {
    backgroundColor: '#2a2a2a', borderRadius: radius.sm,
    paddingHorizontal: space.sm, paddingVertical: 3,
  },
  demoteTxt: {color: colors.textSecondary, fontSize: typeScale.micro, fontWeight: weight.bold},
  kickBtn: {
    backgroundColor: colors.danger, borderRadius: radius.sm,
    paddingHorizontal: space.sm, paddingVertical: 3,
  },
  kickText: {color: '#fff', fontSize: typeScale.micro, fontWeight: weight.bold},
  addMemberBtn: {
    marginTop: space.sm, paddingVertical: 8, alignItems: 'center',
    borderTopWidth: 1, borderTopColor: colors.border,
  },
  addMemberText: {color: colors.accent, fontSize: typeScale.label, fontWeight: weight.semibold},
  chat: {flex: 1, paddingHorizontal: space.md},
  msg: {
    backgroundColor: colors.surface, borderRadius: radius.md, padding: space.sm,
    marginVertical: 3, borderWidth: 1, borderColor: colors.border,
  },
  msgHeader: {flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 3},
  msgAuthor: {color: colors.textSecondary, fontSize: typeScale.caption},
  msgBody: {color: colors.textPrimary, fontSize: typeScale.body, lineHeight: 20},
  empty: {color: colors.textMuted, fontSize: typeScale.label, textAlign: 'center', padding: space.lg},
  composer: {flexDirection: 'row', alignItems: 'flex-end', gap: space.sm, padding: space.md},
  composerInput: {
    flex: 1, color: colors.textPrimary, backgroundColor: colors.surface,
    borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: space.sm, maxHeight: 120,
  },
  sendBtn: {backgroundColor: colors.accent, borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: space.sm},
  sendText: {color: '#fff', fontWeight: weight.semibold},
  joinHint: {color: colors.textMuted, fontSize: typeScale.label, textAlign: 'center', padding: space.md},
  // Modal sheets
  overlay: {flex: 1, backgroundColor: 'rgba(0,0,0,0.7)', justifyContent: 'center', alignItems: 'center'},
  sheet: {
    backgroundColor: colors.surface, borderRadius: radius.lg,
    padding: space.lg, width: '88%',
  },
  sheetTitle: {color: colors.textPrimary, fontSize: typeScale.subheading, fontWeight: weight.bold, marginBottom: space.md},
  sheetInput: {
    color: colors.textPrimary, backgroundColor: colors.surfaceHover,
    borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: space.sm,
    fontSize: typeScale.body,
  },
  switchRow: {flexDirection: 'row', alignItems: 'center', marginTop: space.md, gap: space.sm},
  switchLabel: {color: colors.textPrimary, fontSize: typeScale.body, fontWeight: weight.semibold},
  switchHint: {color: colors.textMuted, fontSize: typeScale.caption, marginTop: 2},
  sheetBtns: {flexDirection: 'row', gap: space.sm, marginTop: space.lg},
  sheetCancel: {
    flex: 1, backgroundColor: colors.surfaceHover, borderRadius: radius.md,
    paddingVertical: 10, alignItems: 'center',
  },
  sheetCancelText: {color: colors.textSecondary, fontWeight: weight.semibold},
  sheetConfirm: {
    flex: 1, backgroundColor: colors.accent, borderRadius: radius.md,
    paddingVertical: 10, alignItems: 'center',
  },
  sheetConfirmText: {color: '#fff', fontWeight: weight.bold},
});
