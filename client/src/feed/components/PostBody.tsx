/**
 * PostBody — renders post/message content the way it will be PUBLISHED:
 *   - Markdown formatting + inline link bubbles (via RichText)
 *   - Image URLs as rendered images
 *   - nostr:nevent1…/note1… URIs as embed cards (NostrLinkPreview)
 *
 * Used for the live composer preview (so the author sees bubbles/embeds, not raw
 * markdown) and anywhere a faithful "as published" body is needed.
 */
import React from 'react';
import {Image, StyleSheet, View, type StyleProp, type TextStyle} from 'react-native';
import {RichText} from './RichText';
import {NostrLinkPreview, type NostrEventSummary} from '../../ui/NostrLinkPreview';
import {radius, space, colors} from '../../ui/theme';

const TOKEN_RE = /(nostr:(?:nevent1|note1)[a-z0-9]+|https?:\/\/[^\s]+)/g;
const IMAGE_RE = /\.(png|jpe?g|gif|webp|bmp|avif)(\?|#|$)/i;

export interface PostBodyProps {
  content: string;
  style?: StyleProp<TextStyle>;
  onLookupEvent?: (id: string) => NostrEventSummary | null;
  onOpenNostrPost?: (id: string) => void;
  /** Render images inline (default true). */
  showImages?: boolean;
}

type Block =
  | {type: 'text'; value: string}
  | {type: 'image'; url: string}
  | {type: 'nostr'; uri: string};

/** Split into text runs (keeping non-image links inline) and image/nostr block elements. */
function toBlocks(content: string): Block[] {
  const blocks: Block[] = [];
  let buffer = '';
  let last = 0;
  const flush = (): void => {
    if (buffer.length > 0) {
      blocks.push({type: 'text', value: buffer});
      buffer = '';
    }
  };
  for (const m of content.matchAll(TOKEN_RE)) {
    buffer += content.slice(last, m.index);
    const tok = m[0];
    last = m.index! + tok.length;
    if (tok.startsWith('nostr:')) {
      flush();
      blocks.push({type: 'nostr', uri: tok});
    } else if (IMAGE_RE.test(tok)) {
      flush();
      blocks.push({type: 'image', url: tok});
    } else {
      buffer += tok; // ordinary link — keep inline so RichText renders the bubble
    }
  }
  buffer += content.slice(last);
  flush();
  return blocks;
}

export function PostBody({
  content,
  style,
  onLookupEvent,
  onOpenNostrPost,
  showImages = true,
}: PostBodyProps): React.JSX.Element {
  const blocks = toBlocks(content);
  return (
    <View>
      {blocks.map((b, i) => {
        if (b.type === 'text') {
          return b.value.trim() ? <RichText key={i} content={b.value} style={style} /> : null;
        }
        if (b.type === 'image') {
          return showImages ? (
            <Image key={i} source={{uri: b.url}} style={s.image} resizeMode="cover" />
          ) : null;
        }
        return (
          <NostrLinkPreview
            key={i}
            uri={b.uri}
            onLookup={onLookupEvent}
            onOpen={onOpenNostrPost}
          />
        );
      })}
    </View>
  );
}

const s = StyleSheet.create({
  image: {
    width: '100%',
    height: 200,
    borderRadius: radius.md,
    marginTop: space.sm,
    backgroundColor: colors.surfaceAlt,
  },
});
