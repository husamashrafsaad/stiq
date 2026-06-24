/**
 * NostrLinkPreview — inline card for nostr:nevent1… / nostr:naddr1… / nostr:note1… URIs.
 *
 * If a lookup function is provided and the referenced event is in the local store, shows the
 * author name and a short content excerpt. Otherwise falls back to a generic "Nostr post" chip.
 * Tapping the card calls onOpen with the resolved event ID.
 */
import React from 'react';
import {Pressable, StyleSheet, Text} from 'react-native';
import {nip19} from 'nostr-tools';
import {colors, space, radius, type as typeScale, weight} from './theme';

export interface NostrEventSummary {
  pubkey: string;
  content: string;
  name?: string;
}

export interface NostrLinkPreviewProps {
  uri: string;
  onLookup?: (id: string) => NostrEventSummary | null;
  onOpen?: (id: string) => void;
}

export function decodeNostrUri(uri: string): string | null {
  try {
    const ref = uri.replace(/^nostr:/, '');
    const decoded = nip19.decode(ref);
    if (decoded.type === 'nevent') return decoded.data.id;
    if (decoded.type === 'note') return decoded.data as string;
    return null;
  } catch {
    return null;
  }
}

function shortNpub(pubkey: string): string {
  try {
    const npub = nip19.npubEncode(pubkey);
    return `${npub.slice(0, 10)}…`;
  } catch {
    return `${pubkey.slice(0, 8)}…`;
  }
}

export function NostrLinkPreview({uri, onLookup, onOpen}: NostrLinkPreviewProps): React.JSX.Element {
  const id = decodeNostrUri(uri);
  const ev = id && onLookup ? onLookup(id) : null;

  return (
    <Pressable
      style={s.card}
      onPress={() => { if (id && onOpen) onOpen(id); }}
      android_ripple={{color: '#ffffff08'}}
    >
      <Text style={s.pill}>nostr post</Text>
      {ev ? (
        <>
          <Text style={s.author}>{ev.name ?? shortNpub(ev.pubkey)}</Text>
          <Text style={s.excerpt} numberOfLines={2}>{ev.content}</Text>
        </>
      ) : (
        <Text style={s.fallback}>{id ? 'Tap to open ↗' : uri.slice(0, 40) + '…'}</Text>
      )}
    </Pressable>
  );
}

const s = StyleSheet.create({
  card: {
    marginTop: space.xs,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderLeftWidth: 3,
    borderLeftColor: colors.accent,
    borderWidth: 1,
    borderColor: colors.border,
    gap: 3,
  },
  pill: {
    fontSize: typeScale.micro,
    color: colors.accent,
    fontWeight: weight.bold,
    letterSpacing: 0.5,
  },
  author: {fontSize: typeScale.caption, color: colors.textMuted, fontWeight: weight.semibold},
  excerpt: {fontSize: typeScale.label, color: colors.textSecondary, lineHeight: 18},
  fallback: {fontSize: typeScale.label, color: colors.textMuted},
});
