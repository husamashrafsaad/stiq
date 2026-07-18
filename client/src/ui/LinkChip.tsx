/**
 * LinkChip — a distinct, self-contained link pill (🔗 domain ▶).
 *
 * Rounded, bordered, subtly-filled chip with a link glyph, the domain (or a title), and an
 * open affordance. Tapping opens a Copy/Open dialog; Open launches the sandboxed SafeWebView.
 * Rendered as its own element (not inline text) so it reads as a clear, tappable object.
 */
import React, {useState} from 'react';
import {Modal, Pressable, StyleSheet, Text, View} from 'react-native';
import Clipboard from '@react-native-clipboard/clipboard';
import {colors, radius, space, type as typeScale, DENSE_MAX_FONT_SCALE} from './theme';
import {fonts} from './typography';
import {openSafeLink} from './safeLink';
import {Icon} from './icons';
import {classifyUrl, detectHomograph, prettyDomain, stripTrackingParams} from '../util/url';

export interface LinkChipProps {
  url: string;
  /** Label override (e.g. a markdown link title); defaults to the domain. */
  label?: string;
}

export function LinkChip({url, label}: LinkChipProps): React.JSX.Element {
  const [dialog, setDialog] = useState(false);
  const [copied, setCopied] = useState(false);

  // Open the cleaned URL (tracking params stripped — a per-recipient token would otherwise
  // tell the poster exactly who clicked). Classify so the dialog can warn about the path.
  const cleaned = stripTrackingParams(url);
  const trackersRemoved = cleaned !== url;
  const info = classifyUrl(cleaned);
  const homograph = detectHomograph(info.host);
  const text = label?.trim() || prettyDomain(url);
  const badge =
    info.kind === 'onion'
      ? {icon: '🧅', text: 'Onion · stays inside Tor', style: s.badgeOnion}
      : info.kind === 'clearnet'
        ? {icon: '🌐', text: 'Clearnet · exits via a Tor node', style: s.badgeClearnet}
        : {icon: '⚠', text: 'Unsupported link', style: s.badgeWarn};

  // Close the dialog, then hand the URL to the app-root private browser (openSafeLink →
  // <SafeLinkHost/>). The host keeps ONE always-mounted <Modal> and just toggles its visibility, so
  // no timer/defer is needed to present it reliably on Android.
  const openWeb = (): void => {
    setDialog(false);
    openSafeLink(cleaned);
  };

  return (
    <>
      <Pressable
        style={({pressed}) => [s.bubble, pressed && s.bubblePressed]}
        onPress={() => { setCopied(false); setDialog(true); }}
        accessibilityLabel={`link ${text}`}>
        <View style={s.icTile}><Icon name="🔗" size={15}/></View>
        <View style={s.bubbleId}>
          <Text style={s.bubbleTitle} numberOfLines={1} maxFontSizeMultiplier={DENSE_MAX_FONT_SCALE}>{text}</Text>
          <Text style={s.bubbleHost} numberOfLines={1} maxFontSizeMultiplier={DENSE_MAX_FONT_SCALE}>{prettyDomain(cleaned)}</Text>
        </View>
        <Text style={s.chevron} maxFontSizeMultiplier={DENSE_MAX_FONT_SCALE}>›</Text>
      </Pressable>

      <Modal visible={dialog} transparent animationType="fade" onRequestClose={() => setDialog(false)}>
        <Pressable style={s.backdrop} onPress={() => setDialog(false)}>
          <Pressable style={s.dialog} onPress={() => {}}>
            <View style={{flexDirection: 'row', alignItems: 'center', gap: 6}}>
              <Icon name="🔗" size={typeScale.body}/>
              <Text style={s.dialogDomain} maxFontSizeMultiplier={DENSE_MAX_FONT_SCALE}>{prettyDomain(cleaned)}</Text>
            </View>
            <View style={[s.badge, badge.style, {flexDirection: 'row', alignItems: 'center', gap: 6}]}>
              <Icon name={badge.icon} size={typeScale.micro}/>
              <Text style={s.badgeText} maxFontSizeMultiplier={DENSE_MAX_FONT_SCALE}>{badge.text}</Text>
            </View>
            {homograph.suspicious && (
              <View style={{flexDirection: 'row', alignItems: 'flex-start', gap: 6}}>
                <Icon name="⚠️" size={typeScale.caption}/>
                <Text style={[s.homograph, {flex: 1}]}>
                  This domain uses {homograph.reason === 'punycode' ? 'punycode (xn--)' : 'non-Latin'} characters and may impersonate another site.
                </Text>
              </View>
            )}
            <Text style={s.dialogUrl} selectable numberOfLines={4}>{cleaned}</Text>
            {trackersRemoved && <Text style={s.note} maxFontSizeMultiplier={DENSE_MAX_FONT_SCALE}>Tracking parameters removed.</Text>}
            <View style={s.actions}>
              <Pressable
                style={[s.actionBtn, s.actionSecondary]}
                onPress={() => { Clipboard.setString(cleaned); setCopied(true); }}>
                <Text style={s.actionSecondaryText} maxFontSizeMultiplier={DENSE_MAX_FONT_SCALE}>{copied ? 'Copied ✓' : trackersRemoved ? 'Copy clean' : 'Copy'}</Text>
              </Pressable>
              <Pressable
                style={[s.actionBtn, s.actionPrimary, info.kind === 'invalid' && s.actionDisabled]}
                disabled={info.kind === 'invalid'}
                onPress={openWeb}>
                <Text style={s.actionPrimaryText} maxFontSizeMultiplier={DENSE_MAX_FONT_SCALE}>Open</Text>
              </Pressable>
            </View>
          </Pressable>
        </Pressable>
      </Modal>
    </>
  );
}

const s = StyleSheet.create({
  // Link bubble (design `.link-bubble`): a block card with an icon tile, title, host, and ›.
  bubble: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
    width: '100%',
    paddingVertical: 11,
    paddingHorizontal: 13,
    borderRadius: 11,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceAlt,
    marginTop: 12,
  },
  bubblePressed: {backgroundColor: colors.surfaceHover, borderColor: colors.borderLight},
  icTile: {
    width: 33,
    height: 33,
    borderRadius: 9,
    backgroundColor: colors.tagBg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chevron: {fontSize: 16, color: colors.textMuted},
  bubbleId: {flex: 1, minWidth: 0},
  bubbleTitle: {fontSize: 14, fontWeight: '600', color: colors.textPrimary},
  bubbleHost: {fontSize: 12, color: colors.textMuted, fontFamily: fonts.mono, marginTop: 2},

  backdrop: {flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', alignItems: 'center', justifyContent: 'center', padding: space.lg},
  dialog: {
    width: '100%', maxWidth: 340, backgroundColor: colors.surface, borderRadius: 16,
    borderWidth: 1, borderColor: colors.border, padding: space.lg, gap: space.sm,
  },
  dialogDomain: {fontSize: typeScale.body, color: colors.link, fontWeight: '600'},
  dialogUrl: {fontSize: typeScale.caption, color: colors.textSecondary, fontWeight: '400'},
  badge: {alignSelf: 'flex-start', borderRadius: radius.sm, paddingHorizontal: 8, paddingVertical: 3},
  badgeOnion: {backgroundColor: '#06281b'},
  badgeClearnet: {backgroundColor: '#3a2a00'},
  badgeWarn: {backgroundColor: '#3a1414'},
  badgeText: {fontSize: typeScale.micro, color: '#e8e8e8', fontWeight: '600'},
  homograph: {fontSize: typeScale.caption, color: '#ffb4b4', fontWeight: '400'},
  note: {fontSize: typeScale.micro, color: colors.textMuted, fontWeight: '400'},
  actions: {flexDirection: 'row', gap: space.sm, marginTop: space.sm},
  actionBtn: {flex: 1, borderRadius: radius.pill, paddingVertical: 10, alignItems: 'center', justifyContent: 'center'},
  actionSecondary: {backgroundColor: colors.surfaceAlt, borderWidth: 1, borderColor: colors.border},
  actionSecondaryText: {color: colors.textPrimary, fontSize: typeScale.caption, fontWeight: '600'},
  actionPrimary: {backgroundColor: colors.accent},
  actionPrimaryText: {color: colors.onAccent, fontSize: typeScale.caption, fontWeight: '600'},
  actionDisabled: {opacity: 0.4},
});
