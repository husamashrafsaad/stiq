/**
 * RichText — minimal, dependency-free Markdown renderer for post bodies.
 *
 * Inline: **bold**, _italic_ / *italic*, __underline__, `code`, `## headings`, and
 * nostr:npub/nprofile @mentions. Links ([title](url) and bare https:// URLs) are pulled OUT
 * of the text and rendered as distinct LinkChip pills beneath the body — a chip can't live
 * inside RN text flow, so giving it its own element is what makes it read as a real object.
 */
import React from 'react';
import {StyleSheet, Text, View, type StyleProp, type TextStyle} from 'react-native';
import {nip19} from 'nostr-tools';
import {colors, type as typeScale, weight} from '../../ui/theme';
import {LinkChip} from '../../ui/LinkChip';
import {ImagePlaceholderCard} from './ImagePlaceholderCard';
import {NostrLinkPreview, type NostrEventSummary} from '../../ui/NostrLinkPreview';
import {decodeNameHeader} from '../../profile/displayName';
import type {ImageMeta} from '../../nostr/imeta';

/** NIP-21/27: a nostr:npub…/nprofile… mention → a short @handle for the chip. */
function mentionHandle(token: string): string {
  try {
    const ref = token.replace(/^nostr:/, '');
    const decoded = nip19.decode(ref);
    const pubkey = decoded.type === 'npub' ? (decoded.data as string)
      : decoded.type === 'nprofile' ? decoded.data.pubkey
      : null;
    if (!pubkey) return '@…';
    const npub = nip19.npubEncode(pubkey);
    return `@${npub.slice(4, 12)}…`;
  } catch {
    return '@…';
  }
}

export interface RichTextProps {
  content: string;
  style?: StyleProp<TextStyle>;
  numberOfLines?: number;
  /** Resolve a quoted post (NIP-18/27 nostr:nevent…/note…) for an inline embed card. */
  onLookupEvent?: (id: string) => NostrEventSummary | null;
  /** Open a quoted post when its embed card is tapped. */
  onOpenNostrPost?: (id: string) => void;
  /**
   * Structured image metadata (NIP-94 `imeta`) from the post's event — carries the BlurHash
   * and sha256 so previews render with zero network and fetches are hash-pinned. Bare image
   * URLs found in the body are merged in (without blurhash) and de-duplicated by URL.
   */
  imageMetas?: ImageMeta[];
}

// Inline tokens (longest/most-specific first). Links are handled separately (extracted to chips).
const INLINE =
  /(nostr:(?:npub1|nprofile1)[a-z0-9]+|\*\*[^*]+\*\*|__[^_]+__|\*[^*\n]+\*|_[^_\n]+_|`[^`\n]+`)/g;
const MENTION = /^nostr:(?:npub1|nprofile1)[a-z0-9]+$/;

// Markdown image syntax: ![alt](url). Extracted to inline image cards (never link bubbles).
const IMAGE_MD = /!\[[^\]\n]*\]\((https?:\/\/[^)\s]+)\)/g;
// A bare URL that points at an image file (so foreign posts with raw image links render too).
const IMAGE_EXT = /\.(?:jpg|jpeg|png|gif|webp)(?:[?#]\S*)?$/i;
// Link tokens, extracted from the body and rendered as chips.
const LINK_RE = /\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)|(https?:\/\/[^\s]+)/g;
// Quoted-post embeds (NIP-18/27).
const EMBED_RE = /nostr:(?:nevent1|note1)[a-z0-9]+/g;

interface LinkRef {
  url: string;
  label?: string;
}

/**
 * Pull links and images out of the content. Markdown images and bare image-file URLs become
 * `images`; everything else becomes a link chip. Returns the remaining text with both removed.
 */
function extractLinksAndImages(content: string): {text: string; links: LinkRef[]; images: string[]} {
  const links: LinkRef[] = [];
  const images: string[] = [];
  // Strip Markdown images first so their inner URL never reaches the link matcher.
  let work = content.replace(IMAGE_MD, (_m, url: string) => {
    images.push(url);
    return '';
  });
  work = work.replace(LINK_RE, (_m, title: string | undefined, mdUrl: string | undefined, bareUrl: string | undefined) => {
    if (mdUrl) links.push({url: mdUrl, label: title});
    else if (bareUrl) {
      if (IMAGE_EXT.test(bareUrl)) images.push(bareUrl);
      else links.push({url: bareUrl});
    }
    return '';
  });
  return {text: work.replace(/[ \t]{2,}/g, ' '), links, images};
}

function renderInline(text: string, keyBase: string): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  let i = 0;
  for (const part of text.split(INLINE)) {
    if (!part) continue;
    const key = `${keyBase}-${i++}`;
    if (MENTION.test(part)) {
      out.push(<Text key={key} style={s.mention}>{mentionHandle(part)}</Text>);
    } else if (part.startsWith('**') && part.endsWith('**')) {
      out.push(<Text key={key} style={s.bold}>{part.slice(2, -2)}</Text>);
    } else if (part.startsWith('__') && part.endsWith('__')) {
      out.push(<Text key={key} style={s.underline}>{part.slice(2, -2)}</Text>);
    } else if (part.startsWith('`') && part.endsWith('`')) {
      out.push(<Text key={key} style={s.code}>{part.slice(1, -1)}</Text>);
    } else if ((part.startsWith('*') && part.endsWith('*')) || (part.startsWith('_') && part.endsWith('_'))) {
      out.push(<Text key={key} style={s.italic}>{part.slice(1, -1)}</Text>);
    } else {
      out.push(part);
    }
  }
  return out;
}

export function RichText({content, style, numberOfLines, onLookupEvent, onOpenNostrPost, imageMetas}: RichTextProps): React.JSX.Element {
  // Quoted-post embeds are pulled out first so they render as cards (only when a resolver is
  // provided; otherwise the raw nostr: token is simply dropped from the text).
  // Strip a leading display-name header (SOH-framed) that authors embed for the relay-blind
  // phonebook; it must never render as body text. Learning the name happens at ingestion.
  const body = decodeNameHeader(content).text;
  const embeds: string[] = [];
  const withoutEmbeds = onLookupEvent
    ? body.replace(EMBED_RE, m => { embeds.push(m); return ''; })
    : body;
  const {text, links, images} = extractLinksAndImages(withoutEmbeds);
  const lines = text.replace(/\n{3,}/g, '\n\n').split('\n');
  const hasText = text.trim().length > 0;

  // Merge imeta-derived images (with BlurHash + sha256) with bare image URLs from the body,
  // de-duplicated by URL — imeta wins so the BlurHash/hash-pin are preserved.
  const imageList: ImageMeta[] = [...(imageMetas ?? [])];
  const seenUrls = new Set(imageList.map(m => m.url));
  for (const url of images) {
    if (!seenUrls.has(url)) {
      seenUrls.add(url);
      imageList.push({url});
    }
  }

  return (
    <View>
      {hasText && (
        <Text style={style} numberOfLines={numberOfLines}>
          {lines.map((line, li) => {
            const heading = /^(#{1,3})\s+(.*)$/.exec(line);
            const prefix = li > 0 ? '\n' : '';
            if (heading) {
              const level = (heading[1] ?? '#').length;
              const hStyle = level === 1 ? s.h1 : level === 2 ? s.h2 : s.h3;
              return (
                <Text key={li}>
                  {prefix}
                  <Text style={hStyle}>{renderInline(heading[2] ?? '', `h${li}`)}</Text>
                </Text>
              );
            }
            return (
              <Text key={li}>
                {prefix}
                {renderInline(line, `l${li}`)}
              </Text>
            );
          })}
        </Text>
      )}
      {imageList.map((m, i) => (
        <ImagePlaceholderCard key={`img-${i}`} meta={m} />
      ))}
      {links.map((l, i) => (
        <LinkChip key={`lk-${i}`} url={l.url} label={l.label} />
      ))}
      {embeds.map((uri, i) => (
        <NostrLinkPreview
          key={`em-${i}`}
          uri={uri}
          onLookup={onLookupEvent}
          onOpen={onOpenNostrPost}
        />
      ))}
    </View>
  );
}

const s = StyleSheet.create({
  bold: {fontWeight: weight.bold},
  italic: {fontStyle: 'italic'},
  underline: {textDecorationLine: 'underline'},
  code: {fontFamily: 'monospace', color: colors.link},
  mention: {color: colors.accent, fontWeight: weight.semibold},
  h1: {fontSize: typeScale.heading, fontWeight: weight.bold, color: colors.textPrimary},
  h2: {fontSize: typeScale.subheading, fontWeight: weight.bold, color: colors.textPrimary},
  h3: {fontSize: typeScale.body, fontWeight: weight.semibold, color: colors.textPrimary},
});
