/**
 * MessageBody — the rendered content of a message: Markdown text (bold/italic/links via RichText),
 * http link chips, and REFERENCED cards for any nostr: ref. The relay-blind identity header is
 * stripped so it never shows as text. Shared by every card layout (channel + group authored).
 */
import React from 'react';
import {StyleSheet, View} from 'react-native';
import type {NostrEventSummary} from '../../../ui/NostrLinkPreview';
import {RichText} from '../../../feed/components/RichText';
import {LinkChip} from '../../../ui/LinkChip';
import {decodeNameHeader} from '../../../profile/displayName';
import {paragraphAlign} from '../../../ui/textDirection';
import {colors, ctType} from '../../tokens';
import {ReferencedCard} from './ReferencedCard';
import {SPACE_EMBED_PREFIX, SPACE_EMBED_RE} from '../../spaceEmbed';

// Nostr refs + http links, PLUS a self-contained `stiq:space:…` channel/group card token (see
// spaceEmbed.ts) — built from SPACE_EMBED_RE's own source so there's exactly one definition of the
// token pattern (bug #12 lesson: every detector must recognize it, and never drift from each other).
const CONTENT_RE = new RegExp(
  `nostr:(?:nevent1|note1|naddr1|nprofile1|npub1)[a-z0-9]+|${SPACE_EMBED_RE.source}|https?://[^\\s]+`,
  'g',
);

type ContentPart =
  | {type: 'text'; value: string}
  | {type: 'link'; url: string}
  | {type: 'nostr'; uri: string};

function splitContent(text: string): ContentPart[] {
  const parts: ContentPart[] = [];
  let last = 0;
  for (const match of text.matchAll(CONTENT_RE)) {
    if (match.index! > last) parts.push({type: 'text', value: text.slice(last, match.index)});
    const m = match[0];
    // A stiq:space token routes through the same 'nostr' bucket as nostr: refs — ReferencedCard
    // detects the SPACE_EMBED_PREFIX itself and renders the offline channel/group card.
    if (m.startsWith('nostr:') || m.startsWith(SPACE_EMBED_PREFIX)) parts.push({type: 'nostr', uri: m});
    else parts.push({type: 'link', url: m});
    last = match.index! + m.length;
  }
  if (last < text.length) parts.push({type: 'text', value: text.slice(last)});
  return parts;
}

export function MessageBody({
  content,
  onLookupEvent,
  onOpenRef,
}: {
  content: string;
  onLookupEvent?: (id: string) => NostrEventSummary | null;
  /** Tap a REFERENCED card → open that event. */
  onOpenRef?: (id: string) => void;
}): React.JSX.Element {
  const parts = splitContent(decodeNameHeader(content).text);
  const textOnly = parts.filter(p => p.type === 'text').map(p => (p.type === 'text' ? p.value : '')).join('');
  const httpLinks = parts.filter(p => p.type === 'link');
  const nostrLinks = parts.filter(p => p.type === 'nostr');

  return (
    <View>
      {/* RichText applies per-paragraph direction internally; we also pass the message's own
          first-strong alignment so a single-line channel message aligns correctly. */}
      {textOnly.trim().length > 0 && <RichText content={textOnly} style={[s.text, paragraphAlign(textOnly)]} />}
      {httpLinks.map((p, i) => (p.type === 'link' ? <LinkChip key={i} url={p.url} /> : null))}
      {nostrLinks.map((p, i) =>
        p.type === 'nostr' ? (
          <ReferencedCard key={i} uri={p.uri} onLookup={onLookupEvent} onOpenRef={onOpenRef} />
        ) : null,
      )}
    </View>
  );
}

const s = StyleSheet.create({
  text: {color: colors.textPrimary, fontSize: ctType.body.fontSize, lineHeight: ctType.body.lineHeight},
});
