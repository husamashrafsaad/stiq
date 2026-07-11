/**
 * Newsstand welcome / home (NEWSSTAND_ARCHITECTURE.md §6; handoff README §2).
 *
 * Shown when the user has no community OR has Newsstand Mode on — the deniability surface (a fully
 * useful zine reader for someone in no community). Centered column: greeting + mono dateline, then
 * the FAN HERO (up to 5 procedural covers fanned from a shared pivot, center = newest pending), then
 * a quiet "Register to a community" link. Tapping the hero opens the stand. Renders entirely from
 * manifest metadata (procedural covers) — no bundle download gates it (pillar 1).
 */
import React from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import {Cover} from './Cover';
import {T, FONT} from './tokens';
import type {Issue, Publication} from '../types';

export interface HomeSlot {
  publication: Publication;
  issue: Issue;
}

export interface NewsstandHomeProps {
  slots: HomeSlot[]; // newest-first pending letters (≤5 shown in the fan)
  now: number; // unix seconds, for the dateline (device-local)
  archiveCount: number;
  joined: boolean;
  onOpenStand: () => void;
  onOpenArchive: () => void;
  onRegisterCommunity?: () => void;
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function dateline(now: number): string {
  const d = new Date(now * 1000);
  return `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`.toUpperCase();
}

const CW = 128;
const CH = 170;

/** Fan position for a slot index: 0,-1,+1,-2,+2 (center = newest). */
function fanPosition(i: number): number {
  return i % 2 === 1 ? -Math.ceil(i / 2) : Math.ceil(i / 2);
}

export function NewsstandHome({
  slots,
  now,
  archiveCount,
  joined,
  onOpenStand,
  onOpenArchive,
  onRegisterCommunity,
}: NewsstandHomeProps): React.JSX.Element {
  const fan = slots.slice(0, 5);
  // pivot at 50% 128% → rotate around a point below the card centre.
  const pivot = 1.28 * CH - 0.5 * CH;

  // Render far cards first so the centre sits on top.
  const ordered = fan.map((slot, i) => ({slot, p: fanPosition(i)})).sort((a, b) => Math.abs(b.p) - Math.abs(a.p));

  return (
    <View style={styles.root}>
      <Text style={styles.greet}>Welcome InCollect</Text>
      <Text style={styles.dateline}>{dateline(now)}</Text>

      <Pressable style={styles.heroArea} onPress={onOpenStand} disabled={fan.length === 0} accessibilityRole="button">
        {fan.length === 0 ? (
          <View style={styles.emptyHero}>
            <Text style={styles.emptyGlyph}>✉</Text>
            <Text style={styles.emptyText}>No letters yet.</Text>
          </View>
        ) : (
          <View style={styles.hero}>
            {ordered.map(({slot, p}) => (
              <View
                key={slot.issue.id}
                style={[
                  styles.card,
                  {
                    transform: [
                      {translateX: p * 26},
                      {translateY: pivot},
                      {rotate: `${p * 13}deg`},
                      {translateY: -pivot},
                    ],
                    zIndex: 10 - Math.abs(p),
                  },
                ]}
              >
                <Cover cover={slot.issue.cover} width={CW} height={CH} />
                {p !== 0 && <View style={[styles.dim, {opacity: 0.24 * Math.abs(p)}]} pointerEvents="none" />}
              </View>
            ))}
          </View>
        )}
      </Pressable>

      <View style={styles.footer}>
        <Pressable onPress={onOpenArchive} hitSlop={10}>
          <Text style={styles.link}>ARCHIVE · {archiveCount} ›</Text>
        </Pressable>
        {!joined && !!onRegisterCommunity && (
          <Pressable onPress={onRegisterCommunity} hitSlop={10}>
            <Text style={styles.link}>REGISTER TO A COMMUNITY</Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: T.bg, alignItems: 'center', justifyContent: 'center', paddingVertical: 40},
  greet: {fontFamily: FONT.serif, fontSize: 27, color: T.text, marginBottom: 8},
  dateline: {fontFamily: FONT.mono, fontSize: 9, letterSpacing: 3, color: T.textFaint, marginBottom: 48},
  heroArea: {height: CH * 1.5, alignItems: 'center', justifyContent: 'center', alignSelf: 'stretch'},
  hero: {width: CW, height: CH, alignItems: 'center', justifyContent: 'center'},
  card: {position: 'absolute', width: CW, height: CH, borderRadius: 10, overflow: 'hidden', shadowColor: '#000', shadowOpacity: 0.5, shadowRadius: 12, shadowOffset: {width: 0, height: 8}, elevation: 8},
  dim: {...StyleSheet.absoluteFillObject, backgroundColor: '#000'},
  emptyHero: {alignItems: 'center', gap: 10},
  emptyGlyph: {fontSize: 40, color: T.textFaint},
  emptyText: {color: T.textDim, fontSize: 14},
  footer: {marginTop: 56, alignItems: 'center', gap: 16},
  link: {fontFamily: FONT.mono, fontSize: 9, letterSpacing: 2, color: T.textDim},
});
