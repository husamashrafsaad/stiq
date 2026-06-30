/**
 * NewMessageScreen — the "New message" phone book (handoff Screen 5). Reached from the inbox ✏️
 * button. A live-filterable list of known contacts; tapping one opens (or starts) a DM with them.
 */
import React, {useMemo, useState} from 'react';
import {FlatList, Pressable, StyleSheet, Text, TextInput, View} from 'react-native';
import type {GradientSpec} from '../../media/gradient';
import {GradientAvatar} from '../../ui/GradientAvatar';
import {colors, ctType, ctRadius, ctWeight} from '../tokens';
import {shortNpub} from './primitives';

export interface Contact {
  /** Hex pubkey — passed back to onSelect. */
  pubkey: string;
  /** npub (display + gradient seed). */
  npub: string;
  /** Display name; falls back to a shortened npub when absent. */
  name?: string;
  gradient?: GradientSpec | null;
}

export function NewMessageScreen({
  contacts,
  onSelect,
  onBack,
}: {
  contacts: Contact[];
  onSelect: (pubkey: string) => void;
  onBack: () => void;
}): React.JSX.Element {
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return contacts;
    return contacts.filter(
      c => (c.name?.toLowerCase().includes(q) ?? false) || c.npub.toLowerCase().includes(q),
    );
  }, [contacts, query]);

  return (
    <View style={s.root}>
      <View style={s.backBar}>
        <Pressable onPress={onBack} hitSlop={8} accessibilityLabel="new-message-back">
          <Text style={s.back}>‹ Channels</Text>
        </Pressable>
      </View>

      <View style={s.head}>
        <Text style={s.title}>New message</Text>
        <View style={s.search}>
          <Text style={s.searchIcon}>🔍</Text>
          <TextInput
            style={s.searchInput}
            value={query}
            onChangeText={setQuery}
            placeholder="Search names or npubs…"
            placeholderTextColor={colors.textMuted}
            autoCapitalize="none"
            autoCorrect={false}
            accessibilityLabel="new-message-search"
          />
        </View>
      </View>

      <Text style={s.eyebrow}>PHONE BOOK</Text>

      <FlatList
        style={s.flex}
        data={filtered}
        keyExtractor={c => c.pubkey}
        ListEmptyComponent={<Text style={s.empty}>No contacts match your search.</Text>}
        renderItem={({item}) => (
          <Pressable style={s.row} onPress={() => onSelect(item.pubkey)} accessibilityLabel={`contact-${item.pubkey}`}>
            <GradientAvatar gradient={item.gradient} seed={item.npub} size={38} shape="circle" />
            <View style={s.rowBody}>
              <Text style={s.name} numberOfLines={1}>{item.name?.trim() || shortNpub(item.npub)}</Text>
              <Text style={s.npub} numberOfLines={1}>{shortNpub(item.npub)}</Text>
            </View>
            <Text style={s.chevron}>›</Text>
          </Pressable>
        )}
      />
    </View>
  );
}

const s = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  flex: {flex: 1},
  backBar: {borderBottomWidth: 1, borderBottomColor: colors.border},
  back: {color: colors.accent, fontSize: 14, fontWeight: ctWeight.semibold, paddingHorizontal: 12, paddingTop: 9, paddingBottom: 8},
  head: {paddingHorizontal: 14, paddingTop: 12, paddingBottom: 6},
  title: {fontSize: 19, fontWeight: ctWeight.bold, color: colors.textPrimary, marginBottom: 10},
  search: {flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: ctRadius.ref, paddingHorizontal: 12, paddingVertical: 9},
  searchIcon: {fontSize: 14, opacity: 0.7},
  searchInput: {flex: 1, color: colors.textPrimary, fontSize: 14, padding: 0},
  eyebrow: {fontSize: ctType.microLabel.fontSize, color: colors.textMuted, fontWeight: ctWeight.bold, letterSpacing: 0.8, textTransform: 'uppercase', paddingHorizontal: 16, paddingTop: 8, paddingBottom: 4},
  row: {flexDirection: 'row', alignItems: 'center', gap: 11, paddingHorizontal: 16, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: colors.border},
  rowBody: {flex: 1, minWidth: 0},
  name: {fontSize: 15, fontWeight: ctWeight.semibold, color: colors.textPrimary},
  npub: {fontSize: 11.5, color: colors.link, fontFamily: 'monospace', marginTop: 1},
  chevron: {color: colors.textMuted, fontSize: 18},
  empty: {textAlign: 'center', color: colors.textMuted, fontSize: 14, paddingVertical: 30, paddingHorizontal: 24},
});
