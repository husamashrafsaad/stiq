/**
 * CreateChannel (PLAN.md §3.7 / Step 21). A minimal form to create an account-owned space.
 *
 * Three types:
 *   - "Open channel"      NIP-53, anyone reads, owner broadcasts → kind='channel', broadcast=false
 *   - "Broadcast channel" NIP-29, admins post, others audience   → kind='group',   broadcast=true
 *   - "Group chat"        NIP-29, everyone chats                 → kind='group',   broadcast=false
 *
 * The two NIP-29 options are only shown when `managedAvailable` is true. When it is false only
 * "Open channel" is available (same as the old single-type fallback).
 */
import React, {useState} from 'react';
import {Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View} from 'react-native';
import type {ChannelMetadata} from '../channels';
import {GradientMaker} from '../../ui/GradientMaker';
import {randomGradient, type GradientSpec} from '../../media/gradient';
import {GradientAvatar} from '../../ui/GradientAvatar';

export type NewSpaceKind = 'channel' | 'group';

/** Internal three-way UI state. Derived to kind/broadcast on submit. */
type SpaceType = 'channel' | 'broadcast' | 'groupchat';

export interface CreateChannelProps {
  onCreate: (
    meta: ChannelMetadata,
    kind: NewSpaceKind,
    closed?: boolean,
    isPrivate?: boolean,
    broadcast?: boolean,
  ) => void;
  /** Whether the relay supports NIP-29 managed groups (shows the broadcast/groupchat tabs). */
  managedAvailable?: boolean;
}

export function CreateChannel({onCreate, managedAvailable = false}: CreateChannelProps): React.JSX.Element {
  const [name, setName] = useState('');
  const [about, setAbout] = useState('');
  const [spaceType, setSpaceType] = useState<SpaceType>('channel');
  const [closed, setClosed] = useState(false);
  const [isPrivate, setIsPrivate] = useState(false);
  const [grad, setGrad] = useState<GradientSpec>(() => randomGradient());
  const [gradOpen, setGradOpen] = useState(false);

  // Derive the values that callers receive.
  const derivedKind: NewSpaceKind = spaceType === 'channel' ? 'channel' : 'group';
  const isBroadcast = spaceType === 'broadcast';
  const isGroupChat = spaceType === 'groupchat';

  const titleLabel =
    spaceType === 'broadcast' ? 'broadcast channel' : spaceType === 'groupchat' ? 'group chat' : 'channel';

  const create = (): void => {
    if (!name.trim()) return;
    const meta: ChannelMetadata = {name: name.trim(), about: about.trim() || undefined, gradient: grad};
    onCreate(
      meta,
      derivedKind,
      isGroupChat ? closed : undefined,
      isGroupChat ? isPrivate : undefined,
      isBroadcast ? true : undefined,
    );
    setName('');
    setAbout('');
    setGrad(randomGradient());
    setGradOpen(false);
  };

  return (
    <ScrollView contentContainerStyle={styles.root} keyboardShouldPersistTaps="handled">
      <Text style={styles.title}>New {titleLabel}</Text>

      {/* ── Type tabs ─────────────────────────────────────────────────────────── */}
      <View style={styles.typeRow}>
        <TypeTab
          label="Open channel"
          sub="NIP-53 · anyone reads"
          active={spaceType === 'channel'}
          onPress={() => setSpaceType('channel')}
        />
        {managedAvailable && (
          <>
            <TypeTab
              label="Broadcast"
              sub="NIP-29 · admins post"
              active={spaceType === 'broadcast'}
              onPress={() => setSpaceType('broadcast')}
            />
            <TypeTab
              label="Group chat"
              sub="NIP-29 · everyone chats"
              active={spaceType === 'groupchat'}
              onPress={() => setSpaceType('groupchat')}
            />
          </>
        )}
      </View>

      {/* ── Metadata ──────────────────────────────────────────────────────────── */}
      <TextInput
        style={styles.input}
        value={name}
        onChangeText={setName}
        placeholder={isGroupChat ? 'Group name' : spaceType === 'broadcast' ? 'Broadcast channel name' : 'Channel name'}
        placeholderTextColor="#6a6a6a"
      />
      <TextInput
        style={styles.input}
        value={about}
        onChangeText={setAbout}
        placeholder="About (optional)"
        placeholderTextColor="#6a6a6a"
      />

      {/* ── Group-chat-only switches ──────────────────────────────────────────── */}
      {isGroupChat && (
        <>
          <View style={styles.closedRow}>
            <View style={{flex: 1}}>
              <Text style={styles.closedLabel}>Closed group</Text>
              <Text style={styles.closedHint}>
                {closed ? 'Joins need an admin to approve' : 'Anyone can join freely'}
              </Text>
            </View>
            <Switch value={closed} onValueChange={setClosed} accessibilityLabel="closed-group-toggle" />
          </View>
          <View style={styles.closedRow}>
            <View style={{flex: 1}}>
              <Text style={styles.closedLabel}>Private group</Text>
              <Text style={styles.closedHint}>
                {isPrivate ? 'Only members can read messages' : 'Anyone can read messages'}
              </Text>
            </View>
            <Switch value={isPrivate} onValueChange={setIsPrivate} accessibilityLabel="private-group-toggle" />
          </View>
        </>
      )}

      {/* ── Gradient picker (all types) ───────────────────────────────────────── */}
      {!gradOpen ? (
        <Pressable
          style={styles.gradRow}
          onPress={() => setGradOpen(true)}
          accessibilityLabel="open-gradient-picker">
          <GradientAvatar gradient={grad} size={40} radius={8} />
          <View style={styles.gradRowText}>
            <Text style={styles.gradRowTitle}>Space gradient</Text>
            <Text style={styles.gradRowHint}>Tap to customise the colour identity</Text>
          </View>
          <Text style={styles.gradRowChevron}>›</Text>
        </Pressable>
      ) : (
        <View style={styles.gradCard}>
          <View style={styles.gradCardHeader}>
            <Text style={styles.gradCardTitle}>SPACE GRADIENT</Text>
            <Pressable hitSlop={8} onPress={() => setGradOpen(false)} accessibilityLabel="close-gradient-picker">
              <Text style={styles.gradDone}>Done</Text>
            </Pressable>
          </View>
          <GradientMaker value={grad} onChange={setGrad} previewSize={100} />
        </View>
      )}

      {/* ── Create button ─────────────────────────────────────────────────────── */}
      <Pressable style={styles.button} onPress={create} accessibilityLabel="create-channel">
        <Text style={styles.buttonText}>Create {titleLabel}</Text>
      </Pressable>
    </ScrollView>
  );
}

function TypeTab({
  label,
  sub,
  active,
  onPress,
}: {
  label: string;
  sub: string;
  active: boolean;
  onPress: () => void;
}): React.JSX.Element {
  return (
    <Pressable
      style={[styles.typeTab, active && styles.typeTabActive]}
      onPress={onPress}
      accessibilityLabel={`type-${label}`}>
      <Text style={[styles.typeTabLabel, active && styles.typeTabLabelActive]}>{label}</Text>
      <Text style={styles.typeTabSub}>{sub}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: {padding: 16, gap: 10},
  title: {color: '#f2f2f2', fontSize: 16, fontWeight: '700', marginBottom: 2},
  typeRow: {flexDirection: 'row', gap: 8, marginBottom: 4},
  typeTab: {
    flex: 1,
    backgroundColor: '#161616',
    borderRadius: 8,
    padding: 10,
    borderWidth: 1,
    borderColor: '#2c2c2e',
  },
  typeTabActive: {borderColor: '#3b82f6', backgroundColor: '#15233f'},
  typeTabLabel: {color: '#cfcfcf', fontWeight: '700', fontSize: 13},
  typeTabLabelActive: {color: '#fff'},
  typeTabSub: {color: '#8a8a8a', fontSize: 11, marginTop: 2},
  input: {color: '#f2f2f2', fontSize: 15, backgroundColor: '#161616', borderRadius: 8, padding: 10},
  closedRow: {flexDirection: 'row', alignItems: 'center'},
  closedLabel: {color: '#f2f2f2', fontSize: 14, fontWeight: '600'},
  closedHint: {color: '#8a8a8a', fontSize: 12, marginTop: 2},
  // Gradient preview row (collapsed)
  gradRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#161616',
    borderRadius: 8,
    padding: 10,
    gap: 12,
    borderWidth: 1,
    borderColor: '#2c2c2e',
  },
  gradRowText: {flex: 1},
  gradRowTitle: {color: '#f2f2f2', fontSize: 14, fontWeight: '600'},
  gradRowHint: {color: '#8a8a8a', fontSize: 12, marginTop: 2},
  gradRowChevron: {color: '#8a8a8a', fontSize: 20},
  // Gradient card (expanded)
  gradCard: {
    backgroundColor: '#161616',
    borderRadius: 8,
    padding: 12,
    borderWidth: 1,
    borderColor: '#2c2c2e',
    gap: 12,
  },
  gradCardHeader: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'},
  gradCardTitle: {color: '#8a8a8a', fontSize: 11, fontWeight: '700', letterSpacing: 0.8},
  gradDone: {color: '#3b82f6', fontSize: 14, fontWeight: '600'},
  button: {backgroundColor: '#2b5fac', borderRadius: 8, padding: 12, alignItems: 'center', marginTop: 4},
  buttonText: {color: '#fff', fontWeight: '600'},
});
