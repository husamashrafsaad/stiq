/**
 * EmbedReader — the full READ view for a self-contained embed that has no published event to open:
 * a `stiq:draft:…` (unpublished writing) or a `stiq:msg:…` (a decrypted snapshot of a PRIVATE
 * channel/group post). Both "travel as an embed" and are read here, NOT as a post — there are no
 * likes, no comments, no space membership, nothing published. A viewer can save either onward to
 * their own embed picker.
 *
 * Opened by the host when a draft/msg embed card is tapped (MainScreen.openEmbedTarget), which decodes
 * the raw token and hands it here. All carried strings were already sanitized/clamped at decode
 * (draftEmbed.ts / msgEmbed.ts), so this component only lays them out.
 */
import React, {useEffect, useState} from 'react';
import {Modal, SafeAreaView, ScrollView, StyleSheet, Text, View} from 'react-native';
import {Press} from '../../ui/Press';
import {colors, radius} from '../../ui/theme';
import {GradientAvatar} from '../../ui/GradientAvatar';
import {RichText} from './RichText';
import {shortenNpub, safeNpubEncode} from '../../util/npub';
import {paragraphAlign} from '../../ui/textDirection';
import type {DraftRef} from '../draftEmbed';
import type {MsgRef} from '../../channels/msgEmbed';

/** What the reader is showing — exactly one of `draft`/`msg`, plus the raw token for save-onward. */
export interface EmbedReaderTarget {
  token: string;
  draft?: DraftRef;
  msg?: MsgRef;
}

export interface EmbedReaderProps {
  target: EmbedReaderTarget | null;
  onClose: () => void;
  /** Save this embed to the viewer's own embed picker (save onward). Omit to hide the action. */
  onSaveEmbed?: (target: EmbedReaderTarget) => void;
  /** Reflect that this embed is already in the viewer's picker (shows "Saved ✓", disables the tap). */
  saved?: boolean;
}

function authorLine(pubkey?: string, name?: string): string {
  if (name) return name;
  if (pubkey) return shortenNpub(safeNpubEncode(pubkey), {lead: 10, tail: 4});
  return '';
}

export function EmbedReader({target, onClose, onSaveEmbed, saved}: EmbedReaderProps): React.JSX.Element {
  const draft = target?.draft;
  const msg = target?.msg;
  const cw = draft?.contentWarning;
  // Content-warning reveal gate — the body stays hidden behind the reason until the reader opts in,
  // matching the app's CW posture. Re-armed whenever a new target opens.
  const [revealed, setRevealed] = useState(false);
  useEffect(() => { setRevealed(false); }, [target?.token]);

  const eyebrow = draft ? 'DRAFT' : 'PRIVATE POST';
  const title = draft?.title ?? '';
  const body = draft?.body ?? msg?.body ?? '';
  const author = draft
    ? authorLine(draft.author, draft.authorName)
    : authorLine(msg?.author, msg?.name);
  const gradient = draft?.authorGradient ?? msg?.gradient;
  const seed = draft?.author ?? msg?.author ?? title ?? 'embed';
  const where = msg?.spaceName ? `from ${msg.spaceName}` : draft ? 'Unpublished draft' : 'from a private space';
  const showBody = !cw || revealed;

  return (
    <Modal visible={!!target} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={s.page}>
        <View style={s.header}>
          <Press onPress={onClose} hitSlop={10} style={s.headerSide}>
            <Text style={s.headerLeft}>‹ Back</Text>
          </Press>
          <Text style={s.headerEyebrow}>{eyebrow}</Text>
          {onSaveEmbed && target ? (
            <Press
              onPress={() => { if (!saved) onSaveEmbed(target); }}
              hitSlop={10}
              disabled={saved}
              style={[s.headerSide, s.headerRight]}
              accessibilityLabel="save this embed">
              <Text style={[s.headerSave, saved && s.headerSaved]}>{saved ? 'Saved ✓' : 'Save to embed'}</Text>
            </Press>
          ) : (
            <View style={[s.headerSide, s.headerRight]} />
          )}
        </View>

        <ScrollView style={s.flex} contentContainerStyle={s.content}>
          <Text style={s.where}>{where}</Text>
          {!!title && <Text style={[s.title, paragraphAlign(title)]}>{title}</Text>}

          {!!author && (
            <View style={s.authorRow}>
              <GradientAvatar gradient={gradient} seed={seed} size={22} />
              <Text style={s.authorName} numberOfLines={1}>{author}</Text>
              <Text style={s.notPublished}>· not published</Text>
            </View>
          )}

          {draft?.label ? (
            <View style={s.labelChip}><Text style={s.labelChipText}>{draft.label}</Text></View>
          ) : null}

          {cw ? (
            <View style={s.cwBox}>
              <Text style={s.cwLabel}>CONTENT WARNING</Text>
              <Text style={s.cwReason}>{cw}</Text>
              {!revealed && (
                <Press style={s.cwReveal} onPress={() => setRevealed(true)}>
                  <Text style={s.cwRevealText}>Show content</Text>
                </Press>
              )}
            </View>
          ) : null}

          {showBody && !!body && (
            <RichText content={body} style={s.body} paragraphSpacing={14} />
          )}

          {draft && draft.tags.length > 0 && (
            <View style={s.tagRow}>
              {draft.tags.map((t, i) => (
                <View key={`${t}-${i}`} style={s.tag}><Text style={s.tagText}>{`#${t}`}</Text></View>
              ))}
            </View>
          )}

          {/* A read-only embed carries no engagement by design — make the absence explicit so it
              never reads as "failed to load". */}
          <Text style={s.footNote}>
            {draft
              ? 'This is a draft shared as an embed — it isn’t published, so it has no likes or comments.'
              : 'This post was shared from a private space as an embed — read-only, with no likes or comments here.'}
          </Text>
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
}

const s = StyleSheet.create({
  page: {flex: 1, backgroundColor: colors.bg},
  flex: {flex: 1},
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  headerSide: {minWidth: 96, justifyContent: 'center'},
  headerRight: {alignItems: 'flex-end'},
  headerLeft: {fontSize: 16, color: colors.textSecondary},
  headerEyebrow: {flex: 1, textAlign: 'center', fontSize: 11, fontWeight: '800', letterSpacing: 1, color: colors.accent},
  headerSave: {fontSize: 15, fontWeight: '600', color: colors.accent},
  headerSaved: {color: colors.textMuted},

  content: {paddingHorizontal: 18, paddingTop: 16, paddingBottom: 48},
  where: {fontSize: 12, color: colors.textMuted, marginBottom: 6},
  title: {fontSize: 24, fontWeight: '700', color: colors.textPrimary, lineHeight: 30, marginBottom: 10},
  authorRow: {flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 14},
  authorName: {fontSize: 14, fontWeight: '600', color: colors.textSecondary, flexShrink: 1},
  notPublished: {fontSize: 12.5, color: colors.textMuted},

  labelChip: {alignSelf: 'flex-start', backgroundColor: colors.surfaceAlt, borderRadius: radius.sm, paddingHorizontal: 8, paddingVertical: 3, marginBottom: 12},
  labelChipText: {fontSize: 11, fontWeight: '700', letterSpacing: 0.4, color: colors.textSecondary},

  cwBox: {
    backgroundColor: colors.surfaceAlt,
    borderRadius: radius.md,
    borderLeftWidth: 3,
    borderLeftColor: colors.warning,
    padding: 12,
    marginBottom: 14,
  },
  cwLabel: {fontSize: 10, fontWeight: '800', letterSpacing: 0.8, color: colors.warning},
  cwReason: {fontSize: 14, color: colors.textSecondary, marginTop: 4},
  cwReveal: {marginTop: 10, alignSelf: 'flex-start', backgroundColor: colors.surfaceHover, borderRadius: radius.sm, paddingHorizontal: 14, paddingVertical: 8},
  cwRevealText: {fontSize: 13.5, fontWeight: '600', color: colors.textPrimary},

  body: {color: colors.textPrimary, fontSize: 16, lineHeight: 24},

  tagRow: {flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 18},
  tag: {backgroundColor: colors.surfaceAlt, borderRadius: radius.pill, paddingHorizontal: 12, paddingVertical: 6},
  tagText: {fontSize: 12.5, color: colors.textSecondary},

  footNote: {fontSize: 12, color: colors.textMuted, marginTop: 24, lineHeight: 17, fontStyle: 'italic'},
});
