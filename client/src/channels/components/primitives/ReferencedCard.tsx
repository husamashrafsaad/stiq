/**
 * ReferencedCard — a post/comment/question referenced inside a message (the "save to embed" target).
 * The mockup's REFERENCED card: accent label, bold title line, muted snippet, author chip, and a 3px
 * accent left bar. Decodes any nostr: ref and resolves the event via `onLookup`.
 */
import React from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import {nip19} from 'nostr-tools';
import type {NostrEventSummary} from '../../../ui/NostrLinkPreview';
import {GradientAvatar} from '../../../ui/GradientAvatar';
import {decodeNameHeader} from '../../../profile/displayName';
import {paragraphAlign} from '../../../ui/textDirection';
import {colors, ctType, ctTracking, ctWeight, ctRadius, ctAvatar, ctSpace} from '../../tokens';
import {npubFor, shortNpub} from './format';

/** Decode any nostr: reference into the bits we can render (id for lookup, author, kind). */
function decodeRef(uri: string): {id?: string; pubkey?: string; kind?: number} {
  try {
    const d = nip19.decode(uri.replace(/^nostr:/, ''));
    if (d.type === 'nevent') return {id: d.data.id, pubkey: d.data.author, kind: d.data.kind};
    if (d.type === 'note') return {id: d.data};
    if (d.type === 'naddr') return {pubkey: d.data.pubkey, kind: d.data.kind};
    if (d.type === 'nprofile') return {pubkey: d.data.pubkey};
    if (d.type === 'npub') return {pubkey: d.data};
  } catch {
    /* unparseable ref */
  }
  return {};
}

export function ReferencedCard({
  uri,
  onLookup,
  onOpenRef,
}: {
  uri: string;
  onLookup?: (id: string) => NostrEventSummary | null;
  /** Tap the card → open the referenced event. Omit to render a non-interactive card. */
  onOpenRef?: (id: string) => void;
}): React.JSX.Element {
  const ref = decodeRef(uri);
  const summary = ref.id && onLookup ? onLookup(ref.id) : null;
  const authorPubkey = summary?.pubkey || ref.pubkey || '';
  const raw = summary ? decodeNameHeader(summary.content).text.replace(/\s+/g, ' ').trim() : '';
  const kind = summary ? undefined : ref.kind; // summaries don't carry kind; fall back to the ref's
  const label =
    kind === 1111 ? 'REFERENCED COMMENT' : kind === 30311 ? 'REFERENCED CHANNEL' : 'REFERENCED POST';
  const title = raw ? raw.slice(0, 70) : 'Referenced post';
  const snippet = raw.length > 70 ? raw.slice(70).trim() : '';
  const npub = authorPubkey ? npubFor(authorPubkey) : '';
  const authorName = summary?.name?.trim() || (npub ? shortNpub(npub, 10, 4) : '');
  const tappable = !!(onOpenRef && ref.id);
  return (
    <Pressable
      style={s.card}
      disabled={!tappable}
      onPress={tappable ? () => onOpenRef!(ref.id!) : undefined}
      accessibilityLabel={tappable ? 'open referenced event' : undefined}>
      <Text style={s.label}>{label}</Text>
      {/* TITLE + SNIPPET are user content → align each to its own first-strong direction. */}
      <Text style={[s.title, paragraphAlign(title)]} numberOfLines={2}>{title}</Text>
      {snippet ? <Text style={[s.snippet, paragraphAlign(snippet)]} numberOfLines={2}>{snippet}</Text> : null}
      {authorPubkey ? (
        <View style={s.authorRow}>
          <GradientAvatar seed={npub} size={ctAvatar.refAuthor} />
          <Text style={s.author} numberOfLines={1}>{authorName}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}

const s = StyleSheet.create({
  card: {
    backgroundColor: colors.surfaceAlt,
    borderRadius: ctRadius.ref,
    paddingHorizontal: ctSpace.refPadX,
    paddingVertical: ctSpace.refPadY,
    marginTop: ctSpace.refTop,
    // Per-side borders (NOT the `borderColor` shorthand): on Android the shorthand silently wins
    // over `borderLeftColor`, painting the thicker left bar grey. Declaring every side explicitly
    // is the only reliable way to get the accent-blue left bar to render on-device.
    borderTopWidth: 1,
    borderRightWidth: 1,
    borderBottomWidth: 1,
    borderTopColor: colors.border,
    borderRightColor: colors.border,
    borderBottomColor: colors.border,
    borderLeftWidth: ctSpace.refBar,
    borderLeftColor: colors.accent,
  },
  label: {
    color: colors.accent,
    fontSize: ctType.refLabel.fontSize,
    fontWeight: ctWeight.bold,
    letterSpacing: ctTracking.refLabel,
    marginBottom: 4,
  },
  title: {color: colors.textPrimary, fontSize: ctType.refTitle.fontSize, fontWeight: ctWeight.semibold},
  snippet: {
    color: colors.textSecondary,
    fontSize: ctType.refSnippet.fontSize,
    lineHeight: ctType.refSnippet.lineHeight,
    marginTop: 2,
  },
  authorRow: {flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 8},
  author: {color: colors.textMuted, fontSize: ctType.refAuthor.fontSize},
});
