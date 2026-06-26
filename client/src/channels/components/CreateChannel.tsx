/**
 * CreateChannel (PLAN.md §3.7 / Step 21). A minimal form to create an account-owned space.
 *
 * Two types: an open NIP-53 channel (anyone can read; owner broadcasts), or — when the relay
 * supports NIP-29 — a relay-managed group (enforced membership, admins can kick). The managed
 * option is hidden unless `managedAvailable`, so a relay without NIP-29 only offers channels.
 */
import React, {useState} from 'react';
import {Pressable, StyleSheet, Switch, Text, TextInput, View} from 'react-native';
import type {ChannelMetadata} from '../channels';

export type NewSpaceKind = 'channel' | 'group';

export interface CreateChannelProps {
  onCreate: (meta: ChannelMetadata, kind: NewSpaceKind, closed?: boolean, isPrivate?: boolean) => void;
  /** Whether the relay supports NIP-29 managed groups (shows the type switch). */
  managedAvailable?: boolean;
}

export function CreateChannel({onCreate, managedAvailable = false}: CreateChannelProps): React.JSX.Element {
  const [name, setName] = useState('');
  const [about, setAbout] = useState('');
  const [kind, setKind] = useState<NewSpaceKind>('channel');
  const [closed, setClosed] = useState(false);
  const [isPrivate, setIsPrivate] = useState(false);

  const create = (): void => {
    if (name.trim()) {
      onCreate(
        {name: name.trim(), about: about.trim() || undefined},
        managedAvailable ? kind : 'channel',
        kind === 'group' ? closed : undefined,
        kind === 'group' ? isPrivate : undefined,
      );
      setName('');
      setAbout('');
    }
  };

  return (
    <View style={styles.root}>
      <Text style={styles.title}>New {kind === 'group' ? 'group' : 'channel'}</Text>

      {managedAvailable && (
        <View style={styles.typeRow}>
          <TypeTab
            label="Open channel"
            sub="NIP-53 · anyone can read"
            active={kind === 'channel'}
            onPress={() => setKind('channel')}
          />
          <TypeTab
            label="Managed group"
            sub="NIP-29 · members only"
            active={kind === 'group'}
            onPress={() => setKind('group')}
          />
        </View>
      )}

      <TextInput
        style={styles.input}
        value={name}
        onChangeText={setName}
        placeholder={kind === 'group' ? 'Group name' : 'Channel name'}
        placeholderTextColor="#6a6a6a"
      />
      <TextInput
        style={styles.input}
        value={about}
        onChangeText={setAbout}
        placeholder="About (optional)"
        placeholderTextColor="#6a6a6a"
      />

      {kind === 'group' && (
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

      <Pressable style={styles.button} onPress={create} accessibilityLabel="create-channel">
        <Text style={styles.buttonText}>Create {kind === 'group' ? 'group' : 'channel'}</Text>
      </Pressable>
    </View>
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
  root: {padding: 16},
  title: {color: '#f2f2f2', fontSize: 16, fontWeight: '700', marginBottom: 10},
  typeRow: {flexDirection: 'row', gap: 8, marginBottom: 12},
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
  input: {color: '#f2f2f2', fontSize: 15, backgroundColor: '#161616', borderRadius: 8, padding: 10, marginBottom: 10},
  closedRow: {flexDirection: 'row', alignItems: 'center', marginBottom: 12},
  closedLabel: {color: '#f2f2f2', fontSize: 14, fontWeight: '600'},
  closedHint: {color: '#8a8a8a', fontSize: 12, marginTop: 2},
  button: {backgroundColor: '#2b5fac', borderRadius: 8, padding: 12, alignItems: 'center'},
  buttonText: {color: '#fff', fontWeight: '600'},
});
