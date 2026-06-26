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
import {colors, radius, space, type as typeScale, weight} from './theme';
import {SafeWebView} from './SafeWebView';
import {classifyUrl, detectHomograph, prettyDomain, stripTrackingParams} from '../util/url';

export interface LinkChipProps {
  url: string;
  /** Label override (e.g. a markdown link title); defaults to the domain. */
  label?: string;
}

export function LinkChip({url, label}: LinkChipProps): React.JSX.Element {
  const [dialog, setDialog] = useState(false);
  const [web, setWeb] = useState(false);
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

  return (
    <>
      <Pressable
        style={({pressed}) => [s.chip, pressed && s.chipPressed]}
        onPress={() => { setCopied(false); setDialog(true); }}
        accessibilityLabel={`link ${text}`}>
        <Text style={s.icon}>🔗</Text>
        <Text style={s.label} numberOfLines={1}>{text}</Text>
        <View style={s.openDot}><Text style={s.openArrow}>▸</Text></View>
      </Pressable>

      <Modal visible={dialog} transparent animationType="fade" onRequestClose={() => setDialog(false)}>
        <Pressable style={s.backdrop} onPress={() => setDialog(false)}>
          <Pressable style={s.dialog} onPress={() => {}}>
            <Text style={s.dialogDomain}>🔗 {prettyDomain(cleaned)}</Text>
            <View style={[s.badge, badge.style]}>
              <Text style={s.badgeText}>{badge.icon} {badge.text}</Text>
            </View>
            {homograph.suspicious && (
              <Text style={s.homograph}>
                ⚠ This domain uses {homograph.reason === 'punycode' ? 'punycode (xn--)' : 'non-Latin'} characters and may impersonate another site.
              </Text>
            )}
            <Text style={s.dialogUrl} selectable numberOfLines={4}>{cleaned}</Text>
            {trackersRemoved && <Text style={s.note}>Tracking parameters removed.</Text>}
            <View style={s.actions}>
              <Pressable
                style={[s.actionBtn, s.actionSecondary]}
                onPress={() => { Clipboard.setString(cleaned); setCopied(true); }}>
                <Text style={s.actionSecondaryText}>{copied ? 'Copied ✓' : trackersRemoved ? 'Copy clean' : 'Copy'}</Text>
              </Pressable>
              <Pressable
                style={[s.actionBtn, s.actionPrimary, info.kind === 'invalid' && s.actionDisabled]}
                disabled={info.kind === 'invalid'}
                onPress={() => { setWeb(true); setDialog(false); }}>
                <Text style={s.actionPrimaryText}>Open ↗</Text>
              </Pressable>
            </View>
          </Pressable>
        </Pressable>
      </Modal>

      {web && <SafeWebView url={cleaned} onClose={() => setWeb(false)} />}
    </>
  );
}

const s = StyleSheet.create({
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    maxWidth: '100%',
    gap: 6,
    paddingLeft: space.sm,
    paddingRight: 4,
    paddingVertical: 4,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.borderLight,
    backgroundColor: colors.surfaceAlt,
    marginTop: 6,
  },
  chipPressed: {backgroundColor: colors.surfaceHover},
  icon: {fontSize: typeScale.caption},
  label: {flexShrink: 1, fontSize: typeScale.label, color: colors.textPrimary, fontWeight: weight.medium},
  openDot: {
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  openArrow: {color: colors.onAccent, fontSize: typeScale.caption, fontWeight: weight.bold, marginLeft: 1},

  backdrop: {flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', alignItems: 'center', justifyContent: 'center', padding: space.lg},
  dialog: {
    width: '100%', maxWidth: 360, backgroundColor: colors.surface, borderRadius: radius.md,
    borderWidth: 1, borderColor: colors.border, padding: space.lg, gap: space.sm,
  },
  dialogDomain: {fontSize: typeScale.body, color: colors.link, fontWeight: weight.semibold},
  dialogUrl: {fontSize: typeScale.caption, color: colors.textSecondary},
  badge: {alignSelf: 'flex-start', borderRadius: radius.sm, paddingHorizontal: 8, paddingVertical: 3},
  badgeOnion: {backgroundColor: '#06281b'},
  badgeClearnet: {backgroundColor: '#3a2a00'},
  badgeWarn: {backgroundColor: '#3a1414'},
  badgeText: {fontSize: typeScale.micro, color: '#e8e8e8', fontWeight: weight.semibold},
  homograph: {fontSize: typeScale.caption, color: '#ffb4b4'},
  note: {fontSize: typeScale.micro, color: colors.textMuted},
  actions: {flexDirection: 'row', gap: space.sm, marginTop: space.sm},
  actionBtn: {flex: 1, borderRadius: radius.pill, paddingVertical: 10, alignItems: 'center', justifyContent: 'center'},
  actionSecondary: {backgroundColor: colors.surfaceAlt, borderWidth: 1, borderColor: colors.border},
  actionSecondaryText: {color: colors.textPrimary, fontSize: typeScale.caption, fontWeight: weight.semibold},
  actionPrimary: {backgroundColor: colors.accent},
  actionPrimaryText: {color: colors.onAccent, fontSize: typeScale.caption, fontWeight: weight.semibold},
  actionDisabled: {opacity: 0.4},
});
