/**
 * LinkCard — detects URLs in text and renders compact domain-only bubbles (PLAN.md Phase 4).
 *
 * The bubble shows only the domain (🔗 domain.com). Tapping it opens a dialog
 * with the full URL and two actions:
 *   - Copy  → copies the full URL to the clipboard
 *   - Open  → launches the URL in the sandboxed in-app SafeWebView (JS disabled,
 *             no cookies, incognito) — never the system browser.
 */
import React, {useState} from 'react';
import {Modal, Pressable, StyleSheet, Text, View} from 'react-native';
import Clipboard from '@react-native-clipboard/clipboard';
import {colors, radius, space, type as typeScale, weight} from './theme';
import {SafeWebView} from './SafeWebView';

const URL_RE = /https?:\/\/[^\s<>"'()]+/g;

/** Extract all HTTP(S) URLs from a string. */
export function extractUrls(text: string): string[] {
  return [...(text.match(URL_RE) ?? [])];
}

export interface LinkCardProps {
  url: string;
}

export function LinkCard({url}: LinkCardProps): React.JSX.Element {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [webOpen, setWebOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  const domain = (() => {
    try {
      return new URL(url).hostname.replace(/^www\./, '');
    } catch {
      return url.slice(0, 40);
    }
  })();

  const copy = (): void => {
    Clipboard.setString(url);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const open = (): void => {
    setDialogOpen(false);
    setWebOpen(true);
  };

  return (
    <>
      <Pressable
        style={s.card}
        onPress={() => setDialogOpen(true)}
        accessibilityLabel="link-card">
        <Text style={s.domain}>🔗 {domain}</Text>
      </Pressable>

      {/* URL action dialog */}
      <Modal
        visible={dialogOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setDialogOpen(false)}>
        <Pressable style={s.backdrop} onPress={() => setDialogOpen(false)}>
          <Pressable style={s.dialog} onPress={() => {}}>
            <Text style={s.dialogDomain}>🔗 {domain}</Text>
            <Text style={s.dialogUrl} selectable numberOfLines={4}>{url}</Text>
            <View style={s.actions}>
              <Pressable style={[s.actionBtn, s.actionSecondary]} onPress={copy}>
                <Text style={s.actionSecondaryText}>{copied ? 'Copied ✓' : 'Copy'}</Text>
              </Pressable>
              <Pressable style={[s.actionBtn, s.actionPrimary]} onPress={open}>
                <Text style={s.actionPrimaryText}>Open ↗</Text>
              </Pressable>
            </View>
          </Pressable>
        </Pressable>
      </Modal>

      {webOpen && <SafeWebView url={url} onClose={() => setWebOpen(false)} />}
    </>
  );
}

const s = StyleSheet.create({
  card: {
    backgroundColor: colors.surfaceAlt,
    borderRadius: radius.sm,
    borderLeftWidth: 3,
    borderLeftColor: colors.accent,
    paddingHorizontal: space.sm,
    paddingVertical: 6,
    marginTop: 4,
  },
  domain: {
    fontSize: typeScale.caption,
    color: colors.link,
    fontWeight: weight.medium,
  },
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
  dialogDomain: {
    fontSize: typeScale.body,
    color: colors.link,
    fontWeight: weight.semibold,
  },
  dialogUrl: {
    fontSize: typeScale.caption,
    color: colors.textSecondary,
  },
  actions: {flexDirection: 'row', gap: space.sm, marginTop: space.sm},
  actionBtn: {
    flex: 1,
    borderRadius: radius.pill,
    paddingVertical: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionSecondary: {backgroundColor: colors.surfaceAlt, borderWidth: 1, borderColor: colors.border},
  actionSecondaryText: {color: colors.textPrimary, fontSize: typeScale.caption, fontWeight: weight.semibold},
  actionPrimary: {backgroundColor: colors.accent},
  actionPrimaryText: {color: colors.onAccent, fontSize: typeScale.caption, fontWeight: weight.semibold},
});
