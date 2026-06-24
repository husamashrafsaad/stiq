/**
 * ImagePlaceholderCard — shown instead of auto-loading images for posts beyond index 9.
 * Tapping reveals the actual image inline (no navigation).
 */
import React, {useState} from 'react';
import {Image, Pressable, StyleSheet, Text, View} from 'react-native';
import {colors, radius, space, type as typeScale} from '../../ui/theme';

function extractDomain(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url.slice(0, 30);
  }
}

export function ImagePlaceholderCard({url}: {url: string}): React.JSX.Element {
  const [loaded, setLoaded] = useState(false);

  if (loaded) {
    return <Image source={{uri: url}} style={s.image} resizeMode="cover" />;
  }

  return (
    <Pressable style={s.placeholder} onPress={() => setLoaded(true)}>
      <Text style={s.icon}>🖼</Text>
      <View style={s.info}>
        <Text style={s.domain}>{extractDomain(url)}</Text>
        <Text style={s.hint}>Tap to load image</Text>
      </View>
      <Text style={s.arrow}>↓</Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  placeholder: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surfaceAlt,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.borderLight,
    marginTop: space.sm,
    padding: space.md,
    gap: space.sm,
  },
  icon: {fontSize: 24},
  info: {flex: 1},
  domain: {fontSize: typeScale.caption, color: colors.textSecondary, fontWeight: '500'},
  hint: {fontSize: typeScale.micro, color: colors.textMuted, marginTop: 2},
  arrow: {fontSize: typeScale.body, color: colors.textMuted},
  image: {
    width: '100%',
    height: 180,
    borderRadius: radius.sm,
    marginTop: space.sm,
    backgroundColor: colors.border,
  },
});
