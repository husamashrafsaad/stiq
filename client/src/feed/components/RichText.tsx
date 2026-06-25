/**
 * RichText — minimal, dependency-free Markdown renderer for post bodies.
 *
 * Supports the same subset the composer's formatting controls produce:
 *   **bold**, _italic_ / *italic*, __underline__, `code`, `## headings`,
 *   and inline links: [title](https://…) — plus bare https:// URLs.
 *
 * Links render INLINE inside the text flow (not pulled out to a separate row),
 * showing the title (or domain). Tapping a link opens a Copy/Open dialog and an
 * in-app sandboxed browser. Self-contained so every surface that renders RichText
 * — including the feed PostCard — gets tappable links for free.
 */
import React, {useState} from 'react';
import {
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type TextStyle,
} from 'react-native';
import Clipboard from '@react-native-clipboard/clipboard';
import {nip19} from 'nostr-tools';
import {colors, radius, space, type as typeScale, weight} from '../../ui/theme';
import {SafeWebView} from '../../ui/SafeWebView';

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
}

function domainOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url.length > 30 ? `${url.slice(0, 30)}…` : url;
  }
}

// Inline tokens, longest/most-specific markers first so links and `__`/`**`
// win over `_`/`*`. A [title](url) link is matched before bare URLs.
const INLINE =
  /(nostr:(?:npub1|nprofile1)[a-z0-9]+|\[[^\]\n]+\]\(https?:\/\/[^)\s]+\)|https?:\/\/[^\s]+|\*\*[^*]+\*\*|__[^_]+__|\*[^*\n]+\*|_[^_\n]+_|`[^`\n]+`)/g;

const MD_LINK = /^\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)$/;
const MENTION = /^nostr:(?:npub1|nprofile1)[a-z0-9]+$/;

function renderInline(
  text: string,
  keyBase: string,
  onLink: (url: string) => void,
): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  let i = 0;
  for (const part of text.split(INLINE)) {
    if (!part) continue;
    const key = `${keyBase}-${i++}`;
    if (MENTION.test(part)) {
      out.push(
        <Text key={key} style={s.mention}>{mentionHandle(part)}</Text>,
      );
      continue;
    }
    const md = MD_LINK.exec(part);
    if (md) {
      const [, title, url] = md;
      out.push(
        <Text key={key} style={s.link} onPress={() => onLink(url!)}>
          {' '}🔗 {title}{' '}
        </Text>,
      );
    } else if (/^https?:\/\//.test(part)) {
      out.push(
        <Text key={key} style={s.link} onPress={() => onLink(part)}>
          {' '}🔗 {domainOf(part)}{' '}
        </Text>,
      );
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

export function RichText({content, style, numberOfLines}: RichTextProps): React.JSX.Element {
  const [dialogUrl, setDialogUrl] = useState<string | null>(null);
  const [webUrl, setWebUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const lines = content.split('\n');
  const onLink = (url: string): void => { setCopied(false); setDialogUrl(url); };

  return (
    <>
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
                <Text style={hStyle}>{renderInline(heading[2] ?? '', `h${li}`, onLink)}</Text>
              </Text>
            );
          }
          return (
            <Text key={li}>
              {prefix}
              {renderInline(line, `l${li}`, onLink)}
            </Text>
          );
        })}
      </Text>

      {/* Link action dialog — only mounted while a link is tapped */}
      {dialogUrl !== null && (
        <Modal transparent visible animationType="fade" onRequestClose={() => setDialogUrl(null)}>
          <Pressable style={s.backdrop} onPress={() => setDialogUrl(null)}>
            <Pressable style={s.dialog} onPress={() => {}}>
              <Text style={s.dialogDomain}>🔗 {domainOf(dialogUrl)}</Text>
              <Text style={s.dialogUrl} selectable numberOfLines={4}>{dialogUrl}</Text>
              <View style={s.actions}>
                <Pressable
                  style={[s.actionBtn, s.actionSecondary]}
                  onPress={() => { Clipboard.setString(dialogUrl); setCopied(true); }}>
                  <Text style={s.actionSecondaryText}>{copied ? 'Copied ✓' : 'Copy'}</Text>
                </Pressable>
                <Pressable
                  style={[s.actionBtn, s.actionPrimary]}
                  onPress={() => { setWebUrl(dialogUrl); setDialogUrl(null); }}>
                  <Text style={s.actionPrimaryText}>Open ↗</Text>
                </Pressable>
              </View>
            </Pressable>
          </Pressable>
        </Modal>
      )}

      {webUrl !== null && <SafeWebView url={webUrl} onClose={() => setWebUrl(null)} />}
    </>
  );
}

const s = StyleSheet.create({
  bold: {fontWeight: weight.bold},
  italic: {fontStyle: 'italic'},
  underline: {textDecorationLine: 'underline'},
  code: {fontFamily: 'monospace', color: colors.link},
  mention: {color: colors.accent, fontWeight: weight.semibold},
  link: {
    // Editorial pill: a tinted accent highlight with accent-colored label, rather than a
    // solid blob. borderRadius is honored inline on iOS; the hair-spaces around the label
    // give horizontal breathing room on Android where inline padding isn't supported.
    color: colors.accent,
    fontWeight: weight.semibold,
    backgroundColor: colors.accentSoft,
    borderRadius: radius.sm,
    overflow: 'hidden',
  },
  h1: {fontSize: typeScale.heading, fontWeight: weight.bold, color: colors.textPrimary},
  h2: {fontSize: typeScale.subheading, fontWeight: weight.bold, color: colors.textPrimary},
  h3: {fontSize: typeScale.body, fontWeight: weight.semibold, color: colors.textPrimary},
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.6)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: space.lg,
  },
  dialog: {
    width: '100%',
    maxWidth: 360,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.lg,
    gap: space.sm,
  },
  dialogDomain: {fontSize: typeScale.body, color: colors.link, fontWeight: weight.semibold},
  dialogUrl: {fontSize: typeScale.caption, color: colors.textSecondary},
  actions: {flexDirection: 'row', gap: space.sm, marginTop: space.sm},
  actionBtn: {flex: 1, borderRadius: radius.pill, paddingVertical: 10, alignItems: 'center', justifyContent: 'center'},
  actionSecondary: {backgroundColor: colors.surfaceAlt, borderWidth: 1, borderColor: colors.border},
  actionSecondaryText: {color: colors.textPrimary, fontSize: typeScale.caption, fontWeight: weight.semibold},
  actionPrimary: {backgroundColor: colors.accent},
  actionPrimaryText: {color: colors.onAccent, fontSize: typeScale.caption, fontWeight: weight.semibold},
});
