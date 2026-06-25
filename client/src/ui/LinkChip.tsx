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

function domainOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url.replace(/^https?:\/\//, '').slice(0, 30);
  }
}

export interface LinkChipProps {
  url: string;
  /** Label override (e.g. a markdown link title); defaults to the domain. */
  label?: string;
}

export function LinkChip({url, label}: LinkChipProps): React.JSX.Element {
  const [dialog, setDialog] = useState(false);
  const [web, setWeb] = useState(false);
  const [copied, setCopied] = useState(false);
  const text = label?.trim() || domainOf(url);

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
            <Text style={s.dialogDomain}>🔗 {domainOf(url)}</Text>
            <Text style={s.dialogUrl} selectable numberOfLines={4}>{url}</Text>
            <View style={s.actions}>
              <Pressable
                style={[s.actionBtn, s.actionSecondary]}
                onPress={() => { Clipboard.setString(url); setCopied(true); }}>
                <Text style={s.actionSecondaryText}>{copied ? 'Copied ✓' : 'Copy'}</Text>
              </Pressable>
              <Pressable
                style={[s.actionBtn, s.actionPrimary]}
                onPress={() => { setWeb(true); setDialog(false); }}>
                <Text style={s.actionPrimaryText}>Open ↗</Text>
              </Pressable>
            </View>
          </Pressable>
        </Pressable>
      </Modal>

      {web && <SafeWebView url={url} onClose={() => setWeb(false)} />}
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
  actions: {flexDirection: 'row', gap: space.sm, marginTop: space.sm},
  actionBtn: {flex: 1, borderRadius: radius.pill, paddingVertical: 10, alignItems: 'center', justifyContent: 'center'},
  actionSecondary: {backgroundColor: colors.surfaceAlt, borderWidth: 1, borderColor: colors.border},
  actionSecondaryText: {color: colors.textPrimary, fontSize: typeScale.caption, fontWeight: weight.semibold},
  actionPrimary: {backgroundColor: colors.accent},
  actionPrimaryText: {color: colors.onAccent, fontSize: typeScale.caption, fontWeight: weight.semibold},
});
