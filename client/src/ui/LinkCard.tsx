/**
 * LinkCard — detects URLs in text and renders compact expandable cards (PLAN.md Phase 4).
 *
 * Tap the card to reveal the full URL and an Open button. Tapping Open
 * launches the URL via the system browser via Linking.
 */
import React, {useState} from 'react';
import {Linking, Pressable, StyleSheet, Text} from 'react-native';
import {colors, radius, space, type as typeScale, weight} from './theme';

const URL_RE = /https?:\/\/[^\s<>"'()]+/g;

/** Extract all HTTP(S) URLs from a string. */
export function extractUrls(text: string): string[] {
  return [...(text.match(URL_RE) ?? [])];
}

export interface LinkCardProps {
  url: string;
}

export function LinkCard({url}: LinkCardProps): React.JSX.Element {
  const [expanded, setExpanded] = useState(false);
  const domain = (() => {
    try {
      return new URL(url).hostname;
    } catch {
      return url.slice(0, 40);
    }
  })();

  return (
    <Pressable
      style={s.card}
      onPress={() => setExpanded(e => !e)}
      accessibilityLabel="link-card">
      <Text style={s.domain}>🔗 {domain}</Text>
      {expanded && (
        <>
          <Text style={s.url} selectable numberOfLines={2}>{url}</Text>
          <Pressable
            style={s.openBtn}
            onPress={() => void Linking.openURL(url)}>
            <Text style={s.openBtnText}>Open ↗</Text>
          </Pressable>
        </>
      )}
    </Pressable>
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
  url: {
    fontSize: typeScale.micro,
    color: colors.textMuted,
    marginTop: 2,
  },
  openBtn: {marginTop: 4, alignSelf: 'flex-start'},
  openBtnText: {fontSize: typeScale.caption, color: colors.accent, fontWeight: weight.semibold},
});
