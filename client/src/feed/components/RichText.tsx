/**
 * RichText — minimal, dependency-free Markdown renderer for post & comment bodies.
 *
 * Inline: **bold**, _italic_/*italic*, __underline__, `code`, `## headings`, nostr: @mentions, and
 * links. Links flow INLINE as tappable chips (🔗 title, underlined, link-coloured) that open an
 * Open/Cancel dialog — matching the design `.link-chip` + `.dlg`. Quoted-post embeds (nostr:) and
 * images render as blocks beneath the text.
 */
import React, {useState} from 'react';
import {Modal, Pressable, StyleSheet, Text, View, type StyleProp, type TextStyle} from 'react-native';
import {nip19} from 'nostr-tools';
import {colors, type as typeScale} from '../../ui/theme';
import {fonts} from '../../ui/typography';
import {SafeWebView} from '../../ui/SafeWebView';
import {classifyUrl, prettyDomain, stripTrackingParams} from '../../util/url';
import {ImagePlaceholderCard} from './ImagePlaceholderCard';
import {NostrLinkPreview, type NostrEventSummary} from '../../ui/NostrLinkPreview';
import {decodeNameHeader} from '../../profile/displayName';
import {dirAlign, firstStrongDir} from '../../ui/textDirection';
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
  /** Structured image metadata (NIP-94 `imeta`). Bare image URLs in the body are merged in. */
  imageMetas?: ImageMeta[];
  /** Vertical gap between paragraphs (design article body = 15). Ignored when clamped. */
  paragraphSpacing?: number;
  /**
   * Collapse line breaks into spaces so a preview body flows and fills every line (feed cards),
   * instead of breaking early and leaving the card half-empty. Matches the mockup's
   * `white-space: normal` cards. Full article/detail bodies omit this to keep paragraph breaks.
   */
  flow?: boolean;
}

// Inline style tokens (links handled separately).
const INLINE =
  /(nostr:(?:npub1|nprofile1)[a-z0-9]+|\*\*[^*]+\*\*|__[^_]+__|\*[^*\n]+\*|_[^_\n]+_|`[^`\n]+`)/g;
const MENTION = /^nostr:(?:npub1|nprofile1)[a-z0-9]+$/;
const IMAGE_MD = /!\[[^\]\n]*\]\((https?:\/\/[^)\s]+)\)/g;
const IMAGE_EXT = /\.(?:jpg|jpeg|png|gif|webp)(?:[?#]\S*)?$/i;
// Markdown link or bare URL.
const LINK_RE = /\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)|(https?:\/\/[^\s]+)/g;
const EMBED_RE = /nostr:(?:nevent1|note1|naddr1)[a-z0-9]+/g;

/** Apply bold/italic/underline/code/mention styling to a plain run of text. */
function renderStyled(text: string, keyBase: string): React.ReactNode[] {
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

/** Render a run of text with inline link chips interleaved with styled text. */
function renderInline(
  text: string,
  keyBase: string,
  onLinkPress: (url: string, title: string) => void,
): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  let last = 0;
  let i = 0;
  for (const m of text.matchAll(LINK_RE)) {
    const [full, mdLabel, mdUrl, bareUrl] = m;
    const offset = m.index;
    if (offset > last) out.push(...renderStyled(text.slice(last, offset), `${keyBase}-${i++}`));
    const url = (mdUrl ?? bareUrl) as string;
    const label = mdLabel ?? prettyDomain(url);
    out.push(
      <Text key={`${keyBase}-lk${i++}`} style={s.linkChip} onPress={() => onLinkPress(url, label)}>
        <Text style={s.lcIc}>🔗</Text>{' '}{label}
      </Text>,
    );
    last = offset + full.length;
  }
  if (last < text.length) out.push(...renderStyled(text.slice(last), `${keyBase}-${i++}`));
  return out;
}

const HEADING = /^(#{1,3})\s+(.*)$/;
function renderLine(line: string, key: string, onLinkPress: (url: string, title: string) => void): React.ReactNode {
  const h = HEADING.exec(line);
  if (h) {
    const level = (h[1] ?? '#').length;
    const hStyle = level === 1 ? s.h1 : level === 2 ? s.h2 : s.h3;
    // A heading is its own <Text>, so it carries its own first-strong direction (Arabic heading
    // right-aligns RTL, English heading stays LTR) independent of the surrounding paragraphs.
    return <Text style={[hStyle, dirAlign(firstStrongDir(h[2] ?? ''))]}>{renderInline(h[2] ?? '', key, onLinkPress)}</Text>;
  }
  return renderInline(line, key, onLinkPress);
}

export function RichText({
  content,
  style,
  numberOfLines,
  onLookupEvent,
  onOpenNostrPost,
  imageMetas,
  paragraphSpacing,
  flow,
}: RichTextProps): React.JSX.Element {
  const [dlg, setDlg] = useState<{url: string; title: string} | null>(null);
  const [web, setWeb] = useState<string | null>(null);
  const onLinkPress = (url: string, title: string): void => setDlg({url, title});

  const body = decodeNameHeader(content).text;
  // Always pull quoted-post embeds (nostr:nevent/note/naddr) out of the body so the raw URI never
  // renders as plain text. They show as embed-card blocks below; without a resolver the card is a
  // minimal "Referenced post · Tap to open" chip rather than a long bech32 string.
  const embeds: string[] = [];
  const withoutEmbeds = body.replace(EMBED_RE, m => { embeds.push(m); return ''; });
  // Pull images (markdown + bare image URLs) out as blocks.
  const images: string[] = [];
  let work = withoutEmbeds.replace(IMAGE_MD, (_m, url: string) => { images.push(url); return ''; });
  work = work.replace(LINK_RE, (full, _md: string | undefined, _mdUrl: string | undefined, bareUrl: string | undefined) => {
    if (bareUrl && IMAGE_EXT.test(bareUrl)) { images.push(bareUrl); return ''; }
    return full;
  });

  // Collapse runs, and trim leading/trailing blank lines so a body that starts with newlines
  // doesn't render an empty gap above the first line (avatar stays top-aligned beside it).
  const text = work.replace(/\n{3,}/g, '\n\n').replace(/[ \t]{2,}/g, ' ').replace(/^\s+|\s+$/g, '');
  const hasText = text.trim().length > 0;

  const imageList: ImageMeta[] = [...(imageMetas ?? [])];
  const seen = new Set(imageList.map(m => m.url));
  for (const url of images) if (!seen.has(url)) { seen.add(url); imageList.push({url}); }

  // Paragraph blocks (real 15px gaps) only when unclamped AND a spacing is requested; otherwise a
  // single clamp-friendly Text.
  const asParagraphs = !numberOfLines && !!paragraphSpacing;

  let textBlock: React.ReactNode = null;
  if (hasText && asParagraphs) {
    const paras = text.split(/\n{2,}/).filter(p => p.trim().length > 0);
    // PER-PARAGRAPH direction: each block resolves its OWN first-strong direction so an Arabic
    // paragraph right-aligns RTL while an adjacent English paragraph stays left-aligned LTR. The
    // inline runs (bold/link/mention) inherit it as children of this directional <Text>.
    textBlock = paras.map((para, pi) => (
      <Text key={`p${pi}`} style={[style, dirAlign(firstStrongDir(para)), pi < paras.length - 1 ? {marginBottom: paragraphSpacing} : null]}>
        {para.split('\n').map((line, li) => (
          <Text key={li}>{li > 0 ? '\n' : ''}{renderLine(line, `p${pi}l${li}`, onLinkPress)}</Text>
        ))}
      </Text>
    ));
  } else if (hasText) {
    // A flowed preview collapses newlines into spaces so the teaser fills every line instead of
    // breaking early (matches the mockup's white-space:normal cards). Unflowed bodies keep breaks.
    // This is a single collapsed <Text>, so it can carry only one direction — use the first
    // paragraph's first-strong direction (the teaser's lead).
    const lines = (flow ? text.replace(/\s*\n+\s*/g, ' ') : text).split('\n');
    textBlock = (
      <Text style={[style, dirAlign(firstStrongDir(text))]} numberOfLines={numberOfLines}>
        {lines.map((line, li) => (
          <Text key={li}>{li > 0 ? '\n' : ''}{renderLine(line, `l${li}`, onLinkPress)}</Text>
        ))}
      </Text>
    );
  }

  const cleaned = dlg ? stripTrackingParams(dlg.url) : '';
  const info = dlg ? classifyUrl(cleaned) : null;

  return (
    <View>
      {textBlock}
      {imageList.map((m, i) => (
        <ImagePlaceholderCard key={`img-${i}`} meta={m} />
      ))}
      {embeds.map((uri, i) => (
        <NostrLinkPreview key={`em-${i}`} uri={uri} onLookup={onLookupEvent} onOpen={onOpenNostrPost} />
      ))}

      {/* External-link dialog (design .dlg) */}
      <Modal visible={!!dlg} transparent animationType="fade" onRequestClose={() => setDlg(null)}>
        <Pressable style={s.dlgBack} onPress={() => setDlg(null)}>
          <Pressable style={s.dlg} onPress={() => {}}>
            <View style={s.dlgHead}>
              <Text style={s.dlgEyebrow}>EXTERNAL LINK</Text>
              <Text style={s.dlgTitle}>{dlg?.title ?? 'Link'}</Text>
              <Text style={s.dlgUrl} numberOfLines={4}>{cleaned}</Text>
            </View>
            <View style={s.dlgFoot}>
              <Pressable style={[s.dlgBtn, s.dlgBtnCancel]} onPress={() => setDlg(null)}>
                <Text style={s.dlgCancelText}>Cancel</Text>
              </Pressable>
              <Pressable
                style={s.dlgBtn}
                disabled={info?.kind === 'invalid'}
                onPress={() => { setWeb(cleaned); setDlg(null); }}>
                <Text style={s.dlgOpenText}>Open link ↗</Text>
              </Pressable>
            </View>
          </Pressable>
        </Pressable>
      </Modal>
      {web && <SafeWebView url={web} onClose={() => setWeb(null)} />}
    </View>
  );
}

const s = StyleSheet.create({
  bold: {fontWeight: '700'},
  italic: {fontStyle: 'italic', fontWeight: '400'},
  underline: {textDecorationLine: 'underline', fontWeight: '400'},
  code: {fontFamily: fonts.mono, color: colors.link},
  mention: {color: colors.accent, fontWeight: '600'},
  h1: {fontSize: typeScale.heading, fontWeight: '700', color: colors.textPrimary},
  h2: {fontSize: typeScale.subheading, fontWeight: '700', color: colors.textPrimary},
  h3: {fontSize: typeScale.body, fontWeight: '600', color: colors.textPrimary},

  // Inline link chip (design .link-chip) + its 🔗 prefix (.lc-ic: faded, slightly smaller)
  linkChip: {color: colors.link, fontWeight: '500', textDecorationLine: 'underline', textDecorationColor: 'rgba(158,198,255,0.42)'},
  lcIc: {opacity: 0.8, fontSize: 12},

  // Link dialog (design .dlg)
  dlgBack: {flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', alignItems: 'center', justifyContent: 'center', padding: 28},
  dlg: {width: '100%', maxWidth: 340, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 16, overflow: 'hidden'},
  dlgHead: {paddingHorizontal: 20, paddingTop: 18, paddingBottom: 16},
  dlgEyebrow: {fontSize: 10, fontWeight: '700', letterSpacing: 0.8, color: colors.textMuted, marginBottom: 9},
  dlgTitle: {fontSize: 16, fontWeight: '600', color: colors.textPrimary, lineHeight: 20.8},
  dlgUrl: {fontSize: 12.5, fontFamily: fonts.mono, color: colors.link, backgroundColor: colors.surfaceAlt, borderWidth: 1, borderColor: colors.border, borderRadius: 9, paddingHorizontal: 12, paddingVertical: 10, marginTop: 13, lineHeight: 18.75},
  dlgFoot: {flexDirection: 'row', borderTopWidth: 1, borderTopColor: colors.border},
  dlgBtn: {flex: 1, paddingVertical: 14, alignItems: 'center', justifyContent: 'center'},
  dlgBtnCancel: {borderRightWidth: 1, borderRightColor: colors.border},
  dlgCancelText: {fontSize: 15, fontWeight: '600', color: colors.textSecondary},
  dlgOpenText: {fontSize: 15, fontWeight: '600', color: colors.accent},
});
