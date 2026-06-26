/**
 * ImagePlaceholderCard — images never auto-load (bandwidth/storage over Tor). Instead we show a
 * heavily-blurred preview of the actual image with a "tap to load" overlay, so the user gets a
 * sense of the picture before committing to the full download. Tapping reveals the crisp image
 * inline (no navigation); tapping the loaded image hides it again.
 */
import React, {useState} from 'react';
import {Image, Pressable, StyleSheet, Text, View} from 'react-native';
import {colors, radius, space, type as typeScale, weight} from '../../ui/theme';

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
    return (
      <Pressable onPress={() => setLoaded(false)}>
        <Image source={{uri: url}} style={s.image} resizeMode="cover" />
      </Pressable>
    );
  }

  return (
    <Pressable style={s.wrap} onPress={() => setLoaded(true)}>
      {/* Blurred preview of the real image (still a Tor fetch, but low-detail) */}
      <Image source={{uri: url}} style={s.preview} resizeMode="cover" blurRadius={28} />
      <View style={s.overlay}>
        <View style={s.loadPill}>
          <Text style={s.loadIcon}>↓</Text>
          <Text style={s.loadText}>Tap to load image</Text>
        </View>
        <Text style={s.domain}>{extractDomain(url)}</Text>
      </View>
    </Pressable>
  );
}

const s = StyleSheet.create({
  wrap: {
    height: 180,
    borderRadius: radius.sm,
    marginTop: space.sm,
    overflow: 'hidden',
    backgroundColor: colors.surfaceAlt,
    justifyContent: 'center',
    alignItems: 'center',
  },
  preview: {...StyleSheet.absoluteFillObject},
  overlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.35)',
    justifyContent: 'center',
    alignItems: 'center',
    gap: space.sm,
  },
  loadPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    backgroundColor: 'rgba(0,0,0,0.55)',
    borderRadius: radius.pill,
    paddingHorizontal: space.md,
    paddingVertical: 8,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.25)',
  },
  loadIcon: {color: '#ffffff', fontSize: typeScale.body, fontWeight: weight.bold},
  loadText: {color: '#ffffff', fontSize: typeScale.caption, fontWeight: weight.semibold},
  domain: {
    color: 'rgba(255,255,255,0.85)',
    fontSize: typeScale.micro,
    backgroundColor: 'rgba(0,0,0,0.45)',
    borderRadius: radius.sm,
    paddingHorizontal: 6,
    paddingVertical: 2,
    overflow: 'hidden',
  },
  image: {
    width: '100%',
    height: 220,
    borderRadius: radius.sm,
    marginTop: space.sm,
    backgroundColor: colors.border,
  },
});
