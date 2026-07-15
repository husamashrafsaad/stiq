/**
 * RichText — minimal, dependency-free Markdown renderer for post & comment bodies.
 *
 * Inline: **bold**, _italic_/*italic*, __underline__, `code`, `## headings`, nostr: @mentions, and
 * links. Links flow INLINE as tappable chips (🔗 title, underlined, link-coloured) that open an
 * Open/Cancel dialog — matching the design `.link-chip` + `.dlg`. Quoted-post embeds (nostr:) and
 * images render as blocks beneath the text.
 */
import React, {useMemo, useState} from 'react';
import {Modal, Pressable, StyleSheet, Text, View, type StyleProp, type TextStyle} from 'react-native';
import * as nip19 from 'nostr-tools/nip19';
import {colors, type as typeScale} from '../../ui/theme';
import {fonts} from '../../ui/typography';
import {openSafeLink} from '../../ui/safeLink';
import {classifyUrl, prettyDomain, stripTrackingParams} from '../../util/url';
import {ImagePlaceholderCard} from './ImagePlaceholderCard';
import {VoicePlayer} from './VoicePlayer';
import {stripInlineVoices, hasInlineVoice, type VoiceMessage} from '../voice';
import {PictureChip} from './PictureChip';
import {stripInlinePictures, hasInlinePicture, type InlinePicture} from '../picture';
import {segmentInlineMedia, type BodySegment} from '../inlineMedia';
import {NostrLinkPreview, type NostrEventSummary} from '../../ui/NostrLinkPreview';
import {decodeNameHeader} from '../../profile/displayName';
import {dirAlign, firstStrongDir} from '../../ui/textDirection';
import type {ImageMeta} from '../../nostr/imeta';
import {SPACE_EMBED_RE} from '../../channels/spaceEmbed';
import {INVITE_LINK_RE} from '../../channels/invite';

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
  /** Tap a `stiq://channel/<id>` invite card → run the in-app accept-invite flow with the RAW url. */
  onOpenInviteLink?: (url: string) => void;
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
// Quoted-post refs, PLUS a self-contained `stiq:space:…` channel/group card token (see spaceEmbed.ts)
// AND a `stiq://channel/<id>` invite link (see invite.ts) — each built from its own RE's source so a
// pattern has exactly one definition (bug #12 lesson: every detector must recognize the token, and
// they must never drift from each other). All three render as trailing embed cards.
const EMBED_RE = new RegExp(
  `nostr:(?:nevent1|note1|naddr1)[a-z0-9]+|${SPACE_EMBED_RE.source}|${INVITE_LINK_RE.source}`,
  'g',
);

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

// ── Block grouping ───────────────────────────────────────────────────────────────────────────────
//
// Beyond inline marks + headings, the shared markdown dialect has line/block constructs that span
// (or stand apart from) a paragraph: bullet lists, numbered lists, blockquotes, and dividers. These
// can't live inside a single flowing <Text> (they need accent bars, indents, sequential numbers), so
// we first group consecutive lines into typed blocks, then render each block as its own element.

const BULLET = /^[-*]\s+(.*)$/; // "- item" or "* item"
const ORDERED = /^\d+\.\s+(.*)$/; // "1. item", "2. item", …
const QUOTE = /^>\s?(.*)$/; // "> quoted"
const DIVIDER = /^(?:---|\*\*\*)$/; // a line that is exactly --- or ***

export type Block =
  | {kind: 'text'; lines: string[]}
  | {kind: 'ul'; items: string[]}
  | {kind: 'ol'; items: string[]}
  | {kind: 'quote'; lines: string[]}
  | {kind: 'hr'};

/**
 * Group a body's lines into typed blocks. Consecutive list/quote lines coalesce into one block;
 * "---"/"***" become a divider; everything else accumulates into a flowing text block (where
 * headings and plain paragraphs are rendered per-line by renderLine). Pure + exported for tests.
 */
export function groupBlocks(lines: string[]): Block[] {
  const blocks: Block[] = [];
  let text: string[] | null = null;
  const flushText = (): void => {
    if (text && text.length > 0) blocks.push({kind: 'text', lines: text});
    text = null;
  };
  for (const line of lines) {
    const trimmed = line.trimEnd();
    let m: RegExpExecArray | null;
    if (DIVIDER.test(trimmed)) {
      flushText();
      blocks.push({kind: 'hr'});
    } else if ((m = BULLET.exec(trimmed))) {
      flushText();
      const prev = blocks[blocks.length - 1];
      if (prev && prev.kind === 'ul') prev.items.push(m[1] ?? '');
      else blocks.push({kind: 'ul', items: [m[1] ?? '']});
    } else if ((m = ORDERED.exec(trimmed))) {
      flushText();
      const prev = blocks[blocks.length - 1];
      if (prev && prev.kind === 'ol') prev.items.push(m[1] ?? '');
      else blocks.push({kind: 'ol', items: [m[1] ?? '']});
    } else if ((m = QUOTE.exec(trimmed))) {
      flushText();
      const prev = blocks[blocks.length - 1];
      if (prev && prev.kind === 'quote') prev.lines.push(m[1] ?? '');
      else blocks.push({kind: 'quote', lines: [m[1] ?? '']});
    } else {
      (text ??= []).push(line);
    }
  }
  flushText();
  return blocks;
}

/** Render one grouped block (list / quote / divider / flowing text) as an element. */
function renderBlock(
  block: Block,
  key: string,
  style: StyleProp<TextStyle>,
  onLinkPress: (url: string, title: string) => void,
): React.ReactNode {
  switch (block.kind) {
    case 'hr':
      return <View key={key} style={s.hr} />;
    case 'ul':
      return (
        <View key={key} style={s.list}>
          {block.items.map((item, i) => (
            <View key={i} style={s.bulletRow}>
              <Text style={s.bulletGlyph}>{'• '}</Text>
              <Text style={[style, s.listText]}>{renderInline(item, `${key}i${i}`, onLinkPress)}</Text>
            </View>
          ))}
        </View>
      );
    case 'ol':
      return (
        <View key={key} style={s.list}>
          {block.items.map((item, i) => (
            <View key={i} style={s.bulletRow}>
              <Text style={s.olIndex}>{`${i + 1}. `}</Text>
              <Text style={[style, s.listText]}>{renderInline(item, `${key}i${i}`, onLinkPress)}</Text>
            </View>
          ))}
        </View>
      );
    case 'quote':
      return (
        <View key={key} style={s.quoteBlock}>
          <View style={s.quoteBar} />
          <Text style={[style, s.quoteText]}>
            {block.lines.map((line, li) => (
              <Text key={li}>{li > 0 ? '\n' : ''}{renderInline(line, `${key}l${li}`, onLinkPress)}</Text>
            ))}
          </Text>
        </View>
      );
    default:
      return (
        <Text key={key} style={style}>
          {block.lines.map((line, li) => (
            <Text key={li}>{li > 0 ? '\n' : ''}{renderLine(line, `${key}l${li}`, onLinkPress)}</Text>
          ))}
        </Text>
      );
  }
}

/** The pure product of parsing a body: what to render, independent of styling & callbacks. */
export interface ParsedRichText {
  /** Body text with identity headers, voice tokens, embeds, and image URLs stripped out. */
  text: string;
  /** Whether {@link text} has any visible content. */
  hasText: boolean;
  /**
   * Inline voice clips (document order), rendered as lazy player bars. Like {@link pics}, these are
   * REFERENCES: each carries only its metadata (mime/duration/waveform) plus a source saying where
   * the audio lives, so parsing a body never touches a clip's payload. The bytes are fetched on the
   * first press of play.
   *
   * (This used to read "rendered as player blocks", against pictures' "lazy chips" — a real asymmetry
   * that this described accurately: a voice clip WAS eagerly parsed and fully staged at parse time
   * while a picture waited for a tap. Both modalities are now lazy, through one shared machine.)
   */
  voices: VoiceMessage[];
  /** Inline pictures (document order), rendered as lazy chips. */
  pics: InlinePicture[];
  /**
   * The body split into ordered text runs + inline media (pictures/voice), so a FULL view can render
   * each media chip exactly where it occurs in the text. Previews ignore this and collect the media
   * at the bottom instead (see {@link RichText}).
   */
  segments: BodySegment[];
  /** Extracted quoted-post embed URIs (nostr:nevent/note/naddr), rendered as cards. */
  embeds: string[];
  /** Merged image list (NIP-94 imeta + bare/markdown image URLs from the body). */
  imageList: ImageMeta[];
}

/** Normalize a text chunk for rendering: collapse blank-line runs + repeated spaces, trim edges. */
function cleanChunk(s: string): string {
  return s.replace(/\n{3,}/g, '\n\n').replace(/[ \t]{2,}/g, ' ').replace(/^\s+|\s+$/g, '');
}

/**
 * Parse a body into its renderable pieces — a pure function of the input text and image metadata,
 * so it can be memoized on those alone (styling, clamping, and link callbacks don't affect it).
 * This is the expensive part of a render: decodeNameHeader + several full-body regex passes
 * (embeds, images, links, whitespace collapse). Memoizing it (see {@link RichText}) means a host
 * re-render that only changes styles/callbacks — e.g. a composer keystroke re-rendering a whole
 * transcript — no longer re-parses every message body. Exported for tests.
 */
export function parseRichText(content: string, imageMetas?: ImageMeta[]): ParsedRichText {
  const rawBody = decodeNameHeader(content).text;
  // Pull quoted-post embeds (nostr:nevent/note/naddr) + image URLs OUT of the body (they render as
  // trailing cards, never as raw text) — but KEEP inline picture/voice tokens in place so they can be
  // positioned within the text (embeds/images don't overlap the `[[…]]` media tokens).
  const embeds: string[] = [];
  const withoutEmbeds = rawBody.replace(EMBED_RE, m => { embeds.push(m); return ''; });
  const images: string[] = [];
  let work = withoutEmbeds.replace(IMAGE_MD, (_m, url: string) => { images.push(url); return ''; });
  work = work.replace(LINK_RE, (full, _md: string | undefined, _mdUrl: string | undefined, bareUrl: string | undefined) => {
    if (bareUrl && IMAGE_EXT.test(bareUrl)) { images.push(bareUrl); return ''; }
    return full;
  });

  // Split the remaining body into an ordered run of text + inline media (No.9 voice + pictures), so a
  // full view can place each chip where it actually sits in the prose.
  const segments: BodySegment[] =
    hasInlineVoice(work) || hasInlinePicture(work)
      ? segmentInlineMedia(work)
      : [{type: 'text', value: work}];
  const voices: VoiceMessage[] = segments.flatMap(seg => (seg.type === 'voice' ? [seg.voice] : []));
  const pics: InlinePicture[] = segments.flatMap(seg => (seg.type === 'pic' ? [seg.pic] : []));

  // Prose-only text (media tokens stripped) for previews + the hasText gate. Collapse runs and trim
  // leading/trailing blank lines so a body that starts with newlines doesn't render an empty gap.
  const stripped =
    voices.length > 0 || pics.length > 0 ? stripInlineVoices(stripInlinePictures(work)) : work;
  const text = cleanChunk(stripped);
  const hasText = text.trim().length > 0;

  const imageList: ImageMeta[] = [...(imageMetas ?? [])];
  const seen = new Set(imageList.map(m => m.url));
  for (const url of images) if (!seen.has(url)) { seen.add(url); imageList.push({url}); }

  return {text, hasText, voices, pics, segments, embeds, imageList};
}

export function RichText({
  content,
  style,
  numberOfLines,
  onLookupEvent,
  onOpenNostrPost,
  onOpenInviteLink,
  imageMetas,
  paragraphSpacing,
  flow,
}: RichTextProps): React.JSX.Element {
  const [dlg, setDlg] = useState<{url: string; title: string} | null>(null);
  const onLinkPress = (url: string, title: string): void => setDlg({url, title});

  // Open a vetted link: close this dialog and hand the URL to the app-root private browser via
  // openSafeLink() → <SafeLinkHost/>. The host keeps ONE always-mounted <Modal> and just toggles its
  // visibility, so no timer/defer is needed — this dialog (visible→false) and the browser Modal
  // (visible→true) are independent toggles on already-attached windows, not a create-mid-dismiss.
  const openExternal = (target: string): void => {
    setDlg(null);
    openSafeLink(target);
  };

  // Memoize the expensive parse (decodeNameHeader + several whole-body regex passes) on its ONLY
  // inputs — the content string and image metadata. Everything below (styling, clamping, link
  // callbacks) is cheap element assembly. This is prop-driven, not a module cache, so it can't leak
  // across posts: a different content string is a different memo. Result: a host that re-renders
  // for unrelated reasons (a composer keystroke re-rendering the whole transcript) reuses the parse.
  const metaKey = imageMetas ? imageMetas.map(m => m.url).join('|') : '';
  const {text, hasText, voices, pics, segments, embeds, imageList} = useMemo(
    () => parseRichText(content, imageMetas),
    // metaKey is the stable derived key for imageMetas (parse depends only on the image URLs).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [content, metaKey],
  );

  // Paragraph blocks (real 15px gaps) only when unclamped AND a spacing is requested; otherwise a
  // single clamp-friendly Text.
  const asParagraphs = !numberOfLines && !!paragraphSpacing;
  // A FULL body (post detail, comment, chat bubble) is unclamped and not collapsed into one flowed
  // line. There, lists / quotes / dividers render as their own block elements (accent bars, indents,
  // sequential numbers), AND inline media (pictures / voice) is placed EXACTLY where it sits in the
  // prose. A clamped/flowed teaser (feed card) instead keeps a single Text so numberOfLines can clamp
  // and white-space:normal cards fill every line, and collects its media at the bottom (below).
  const full = !numberOfLines && !flow;

  // Render one text chunk (a run of prose between inline media) as paragraphs-with-spacing or grouped
  // blocks. Returns null for an empty/whitespace-only chunk so media that abuts media leaves no gap.
  const renderTextChunk = (chunk: string, keyBase: string): React.ReactNode => {
    const t = cleanChunk(chunk);
    if (!t) return null;
    if (asParagraphs) {
      // PER-PARAGRAPH direction: each paragraph resolves its OWN first-strong direction so an Arabic
      // paragraph right-aligns RTL while an adjacent English one stays LTR. The direction rides on the
      // text style passed into renderBlock, so the inline runs (bold/link/mention) inherit it.
      const paras = t.split(/\n{2,}/).filter(p => p.trim().length > 0);
      return paras.map((para, pi) => {
        const blocks = groupBlocks(para.split('\n'));
        const wrapStyle = pi < paras.length - 1 ? {marginBottom: paragraphSpacing} : null;
        const paraStyle = [style, dirAlign(firstStrongDir(para))];
        return (
          <View key={`${keyBase}p${pi}`} style={wrapStyle}>
            {blocks.map((b, bi) => renderBlock(b, `${keyBase}p${pi}b${bi}`, paraStyle, onLinkPress))}
          </View>
        );
      });
    }
    // Group line/block constructs (lists, quotes, dividers) as blocks. Direction from first-strong.
    const blocks = groupBlocks(t.split('\n'));
    const blockStyle = [style, dirAlign(firstStrongDir(t))];
    return (
      <View key={keyBase}>{blocks.map((b, bi) => renderBlock(b, `${keyBase}b${bi}`, blockStyle, onLinkPress))}</View>
    );
  };

  let bodyContent: React.ReactNode = null;
  if (full) {
    // Interleave text + media in document order: a picture/voice chip renders right where it was
    // inserted, not appended after the whole body.
    bodyContent = segments.map((seg, i) => {
      if (seg.type === 'pic') return <PictureChip key={`seg${i}`} picture={seg.pic} />;
      if (seg.type === 'voice') return <VoicePlayer key={`seg${i}`} voice={seg.voice} />;
      return renderTextChunk(seg.value, `seg${i}`);
    });
  } else if (hasText) {
    // A flowed preview collapses newlines into spaces so the teaser fills every line instead of
    // breaking early (matches the mockup's white-space:normal cards). Unflowed bodies keep breaks.
    // This is a single collapsed <Text>, so it can carry only one direction — use the first
    // paragraph's first-strong direction (the teaser's lead).
    const lines = (flow ? text.replace(/\s*\n+\s*/g, ' ') : text).split('\n');
    bodyContent = (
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
      {bodyContent}
      {/* PREVIEW/teaser only: voice + picture chips collect at the bottom of the card (so a picture
          added at the START of a post shows UNDER the teaser). In FULL mode they're already inline. */}
      {!full && voices.map((v, i) => (
        <VoicePlayer key={`voice-${i}`} voice={v} />
      ))}
      {!full && pics.map((p, i) => (
        <PictureChip key={`pic-${i}`} picture={p} />
      ))}
      {imageList.map((m, i) => (
        <ImagePlaceholderCard key={`img-${i}`} meta={m} />
      ))}
      {embeds.map((uri, i) => (
        <NostrLinkPreview key={`em-${i}`} uri={uri} onLookup={onLookupEvent} onOpen={onOpenNostrPost} onOpenInvite={onOpenInviteLink} />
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
                onPress={() => openExternal(cleaned)}>
                <Text style={s.dlgOpenText}>Open link</Text>
              </Pressable>
            </View>
          </Pressable>
        </Pressable>
      </Modal>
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

  // Bullet / numbered lists — a marker column + the inline-rendered item text.
  list: {marginVertical: 4},
  bulletRow: {flexDirection: 'row', alignItems: 'flex-start', marginBottom: 3},
  bulletGlyph: {color: colors.textSecondary, fontWeight: '700'},
  olIndex: {color: colors.textSecondary, fontWeight: '600', fontVariant: ['tabular-nums']},
  listText: {flex: 1},

  // Blockquote — a left accent bar + muted italic text (design quoted block).
  quoteBlock: {flexDirection: 'row', marginVertical: 6},
  quoteBar: {width: 3, borderRadius: 2, backgroundColor: colors.accent, marginRight: 10, alignSelf: 'stretch'},
  quoteText: {flex: 1, fontStyle: 'italic', color: colors.textSecondary},

  // Divider — a thin horizontal rule.
  hr: {height: StyleSheet.hairlineWidth, backgroundColor: colors.border, marginVertical: 12},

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
