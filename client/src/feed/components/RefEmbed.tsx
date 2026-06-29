/**
 * RefEmbed — a "referenced post / comment / channel post" embed card (design spec `.ref-embed`).
 *
 * A copied Stiq link to another post or comment renders as this card: an accent-railed block with
 * a kind eyebrow, the place it lives, a title, a short excerpt, and the author's identity. Tapping
 * it navigates to the target — it works the same inside a feed card, a post detail, or a comment.
 */
import React from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import {nip19} from 'nostr-tools';
import {colors, radius} from '../../ui/theme';
import {GradientAvatar} from '../../ui/GradientAvatar';
import type {GradientSpec} from '../../media/gradient';
import {Kind} from '../../nostr/events';
import type {NostrEventSummary} from '../../ui/NostrLinkPreview';

/** The display fields a reference embed renders. */
export interface RefEmbedView {
  /** Eyebrow, e.g. "Referenced post" / "Referenced comment" / "Referenced channel post". */
  kind: string;
  /** Where it lives, e.g. "the community" or a parent post's title. */
  where?: string;
  title: string;
  snip?: string;
  name?: string;
  gradient?: GradientSpec | null;
  /** Seed (npub/pubkey) used to derive the avatar gradient when none is given. */
  seed?: string;
}

function shortNpub(pubkey: string): string {
  try {
    const npub = nip19.npubEncode(pubkey);
    return `${npub.slice(0, 10)}…`;
  } catch {
    return `${pubkey.slice(0, 8)}…`;
  }
}

/** A bare nostr: reference token (or bech32 id) — never a meaningful title/snippet. */
const BARE_REF = /^(?:nostr:)?(?:nevent1|naddr1|note1|npub1|nprofile1)[a-z0-9]+$/i;

/** True when a string is blank or is itself a raw nostr ref/bech32 token (not real content). */
function isRawRef(s: string | undefined): boolean {
  const t = (s ?? '').trim();
  return t.length === 0 || BARE_REF.test(t);
}

/** Strip inline nostr: reference tokens (embeds/mentions) out of a content excerpt. */
const EMBED_TOKEN = /(?:nostr:)?(?:nevent1|naddr1|note1|npub1|nprofile1)[a-z0-9]+/gi;

/** Truncate, but never surface a raw nostr: URI as content — return '' so callers can fall back. */
function truncate(s: string, n: number): string {
  const t = s.replace(EMBED_TOKEN, ' ').replace(/\s+/g, ' ').trim();
  if (!t || isRawRef(t)) return '';
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

const CHANNEL_KINDS = new Set<number>([Kind.ChannelMessage, Kind.LiveChat]);

/**
 * Map a resolved event summary into the embed's display fields. Posts read as
 * "Referenced post · in the community"; comments as "Referenced comment · in <root>".
 */
export function embedFromSummary(summary: NostrEventSummary | null): RefEmbedView | null {
  if (!summary) return null;
  const isComment = summary.kind === Kind.Comment || !!summary.rootTitle;
  const isChannel = summary.kind != null && CHANNEL_KINDS.has(summary.kind);
  const author = summary.name?.trim() || shortNpub(summary.pubkey);
  if (isComment) {
    return {
      kind: 'Referenced comment',
      where: isRawRef(summary.rootTitle) ? undefined : truncate(summary.rootTitle ?? '', 48) || undefined,
      title: author,
      snip: truncate(summary.content, 140) || undefined,
      name: author,
      gradient: summary.gradient,
      seed: summary.pubkey,
    };
  }
  // A real title wins; else a clean content excerpt; else a generic label — never the raw URI.
  const cleanTitle = isRawRef(summary.title) ? '' : (summary.title ?? '').trim();
  const excerpt = truncate(summary.content, 90);
  return {
    kind: isChannel ? 'Referenced channel post' : 'Referenced post',
    where: isChannel ? 'a channel' : 'the community',
    title: cleanTitle || excerpt || 'Tap to open',
    snip: cleanTitle ? (truncate(summary.content, 140) || undefined) : undefined,
    name: author,
    gradient: summary.gradient,
    seed: summary.pubkey,
  };
}

export interface RefEmbedProps {
  view: RefEmbedView;
  onPress?: () => void;
}

export function RefEmbed({view, onPress}: RefEmbedProps): React.JSX.Element {
  return (
    <Pressable
      style={({pressed}) => [s.embed, pressed && s.embedPressed]}
      onPress={onPress}
      accessibilityRole="button"
      android_ripple={{color: '#ffffff08'}}>
      {/* Accent left rail as an absolute bar — Android renders per-side border color unreliably
          when borderRadius is set, so this guarantees a crisp stiq-blue wall. */}
      <View style={s.rail} pointerEvents="none" />
      <View style={s.top}>
        <Text style={s.kind} numberOfLines={1}>{view.kind.toUpperCase()}</Text>
        {view.where ? <Text style={s.where} numberOfLines={1}>{`in ${view.where}`}</Text> : null}
      </View>
      <Text style={s.title}>{view.title}</Text>
      {view.snip ? <Text style={s.snip} numberOfLines={2}>{view.snip}</Text> : null}
      {view.name ? (
        <View style={s.by}>
          <GradientAvatar gradient={view.gradient} seed={view.seed ?? view.name} size={16} />
          <Text style={s.byName} numberOfLines={1}>{view.name}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}

const s = StyleSheet.create({
  embed: {
    position: 'relative',
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    overflow: 'hidden',
    paddingVertical: 11,
    paddingRight: 13,
    paddingLeft: 17, // 13 + room for the 4px accent rail
    marginTop: 12,
  },
  embedPressed: {backgroundColor: colors.surfaceHover},
  rail: {position: 'absolute', left: 0, top: 0, bottom: 0, width: 4, backgroundColor: colors.accent},
  top: {flexDirection: 'row', alignItems: 'center', gap: 7, marginBottom: 6},
  kind: {fontSize: 10, fontWeight: '700', letterSpacing: 0.7, color: colors.accent, flexShrink: 0},
  where: {fontSize: 11, color: colors.textMuted, flexShrink: 1, fontWeight: '400'},
  title: {fontSize: 14.5, fontWeight: '600', color: colors.textPrimary, lineHeight: 18.85},
  snip: {fontSize: 13, lineHeight: 19.5, color: colors.textSecondary, marginTop: 3, fontWeight: '400'},
  by: {flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 9},
  byName: {fontSize: 11.5, color: colors.textMuted, flexShrink: 1, fontWeight: '400'},
});
