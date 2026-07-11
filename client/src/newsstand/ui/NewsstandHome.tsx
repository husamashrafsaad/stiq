/**
 * Newsstand welcome / home — a token-for-token port of the prototype's `renderWelcome`
 * (design_files/newsstand/app.js) + `.wel`/`.wel-greet`/`.fan`/`.fan-c`/`.wel-reg` (Prototype.html).
 *
 * Shown when the user has no community OR has Newsstand Mode on (the deniability surface). A centred
 * column over a radial-gradient ground: greeting "Welcome InCollect" (serif 27, weight 400) + a mono
 * dateline, then the FAN HERO — up to 5 procedural covers fanned from a shared pivot at 50% 128%
 * (pure rotation p·13°, brightness falloff, centre = newest), then a quiet "Register to a community"
 * link. Tapping the fan opens the stand. Renders entirely from procedural covers — no download
 * gates it (pillar 1). The prototype welcome has NO archive link; the archive is reached from the
 * stand.
 */
import React from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import Svg, {Defs, RadialGradient, Rect, Stop} from 'react-native-svg';
import {Cover} from './Cover';
import {T, FONT} from './tokens';
import type {Issue, Publication} from '../types';

/** covers/.fan::before + .deck::before — soft blue halo bleeding past the hero (rgba(158,198,255,.07)). */
function FanGlow({v, h}: {v: number; h: number}): React.JSX.Element {
  return (
    <Svg style={{position: 'absolute', top: -v, bottom: -v, left: -h, right: -h}} pointerEvents="none">
      <Defs>
        <RadialGradient id="fanglow" cx="50%" cy="50%" rx="50%" ry="50%">
          <Stop offset="0" stopColor="#9ec6ff" stopOpacity={0.07} />
          <Stop offset="0.72" stopColor="#9ec6ff" stopOpacity={0} />
        </RadialGradient>
      </Defs>
      <Rect x="0" y="0" width="100%" height="100%" fill="url(#fanglow)" />
    </Svg>
  );
}

export interface HomeSlot {
  publication: Publication;
  issue: Issue;
}

export interface NewsstandHomeProps {
  slots: HomeSlot[]; // newest-first pending letters (≤5 shown in the fan)
  now: number; // unix seconds, for the dateline (device-local)
  joined: boolean;
  onOpenStand: () => void;
  onRegisterCommunity?: () => void;
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// app.js dateline: toLocaleDateString('en-GB',{weekday,day,month}) → e.g. "FRIDAY 10 JULY".
function dateline(now: number): string {
  const d = new Date(now * 1000);
  return `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`.toUpperCase();
}

const CW = 128; // .fan-c width
const CH = 170; // .fan-c height
// fanPos = [0,-1,1,-2,2] (centre = newest); dim = max(.42, 1 - |p|·.24); z = 5 - |p|.
const FAN_POS = [0, -1, 1, -2, 2];

export function NewsstandHome({slots, now, joined, onOpenStand, onRegisterCommunity}: NewsstandHomeProps): React.JSX.Element {
  const fan = slots.slice(0, 5);
  // Render far cards first so the centre sits on top (z = 5 - |p|).
  const ordered = fan
    .map((slot, i) => ({slot, p: FAN_POS[i] ?? 0}))
    .sort((a, b) => Math.abs(b.p) - Math.abs(a.p));

  return (
    <View style={styles.root}>
      {/* .wel background: radial-gradient(130% 90% at 50% -8%, #18181c, #101013 55%, #0d0d10) */}
      <Svg style={StyleSheet.absoluteFill} pointerEvents="none">
        <Defs>
          <RadialGradient id="welbg" cx="50%" cy="-8%" rx="130%" ry="90%">
            <Stop offset="0" stopColor="#18181c" />
            <Stop offset="0.55" stopColor="#101013" />
            <Stop offset="1" stopColor="#0d0d10" />
          </RadialGradient>
        </Defs>
        <Rect x="0" y="0" width="100%" height="100%" fill="url(#welbg)" />
      </Svg>

      {/* top auto-margin (= .wel-greet margin-top:auto) */}
      <View style={styles.spacer} />

      <View style={styles.greet}>
        <Text style={styles.greetLine}>Welcome InCollect</Text>
        <Text style={styles.dateline}>{dateline(now)}</Text>
      </View>

      {fan.length === 0 ? (
        // heroEmpty — a bare .deck (192×256, marginTop 34) with the italic "doormat is clear" note.
        <Pressable style={styles.deck} onPress={onOpenStand} disabled accessibilityRole="button" accessibilityLabel="Open your newsstand">
          <FanGlow v={52} h={64} />
          <Text style={styles.deckEmptyText}>The doormat is clear.</Text>
        </Pressable>
      ) : (
        <Pressable style={styles.fan} onPress={onOpenStand} accessibilityRole="button" accessibilityLabel="Open your newsstand">
          <FanGlow v={40} h={58} />
          {ordered.map(({slot, p}) => {
            const overlay = Math.min(0.58, Math.abs(p) * 0.24); // 1 - brightness(dim)
            return (
              <View
                key={slot.issue.id}
                style={[
                  styles.fanCard,
                  {transform: [{rotate: `${p * 13}deg`}], transformOrigin: '50% 128%', zIndex: 5 - Math.abs(p)},
                ]}>
                <Cover cover={slot.issue.cover} width={CW} height={CH} size="sm" />
                {/* .fan-c::after — 1px inner border */}
                <View style={styles.cardBorder} pointerEvents="none" />
                {overlay > 0 && <View style={[styles.dim, {opacity: overlay}]} pointerEvents="none" />}
              </View>
            );
          })}
        </Pressable>
      )}

      {/* bottom auto-margin (= .wel-reg margin-top:auto) */}
      <View style={styles.spacer} />

      {!joined && !!onRegisterCommunity ? (
        <Pressable onPress={onRegisterCommunity} hitSlop={10}>
          <Text style={styles.reg}>Register to a community</Text>
        </Pressable>
      ) : (
        <View style={styles.regPlaceholder} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  // .wel: padding 22 26 18; centred column
  root: {flex: 1, alignItems: 'center', paddingTop: 22, paddingHorizontal: 26, paddingBottom: 18, backgroundColor: '#0d0d10'},
  spacer: {flex: 1},
  // .wel-greet: gap 12, centred
  greet: {alignItems: 'center'},
  // .wel-greet b: serif 27, weight 400
  greetLine: {fontFamily: FONT.serif, fontWeight: '400', fontSize: 27, color: T.text, textAlign: 'center'},
  // .gdate: mono 9, ls .3em (+ .3em left pad re-centres the trailing letter-spacing), uppercase, dim
  dateline: {fontFamily: FONT.mono, fontSize: 9, letterSpacing: 9 * 0.3, paddingLeft: 9 * 0.3, color: T.textFaint, marginTop: 12},
  // .fan: 256×238, margin-top 26
  fan: {width: 256, height: 238, marginTop: 26, alignItems: 'center', justifyContent: 'flex-end'},
  // .fan-c: 128×170, centred (left:50% margin-left:-64) + anchored near bottom (bottom:14), rotated
  // from a low pivot (transformOrigin 50% 128%).
  fanCard: {position: 'absolute', bottom: 14, left: (256 - CW) / 2, width: CW, height: CH, borderRadius: 10, overflow: 'hidden', shadowColor: '#000', shadowOpacity: 0.55, shadowRadius: 18, shadowOffset: {width: 0, height: 16}, elevation: 12, backgroundColor: '#000'},
  cardBorder: {...StyleSheet.absoluteFillObject, borderRadius: 10, borderWidth: 1, borderColor: 'rgba(255,255,255,0.12)'},
  dim: {...StyleSheet.absoluteFillObject, backgroundColor: '#000'},
  // heroEmpty .deck: 192×256 outline card, marginTop 34, italic serif note
  deck: {marginTop: 34, width: 192, height: 256, borderRadius: 13, borderWidth: 1, borderColor: T.borderLight, backgroundColor: 'rgba(255,255,255,0.02)', alignItems: 'center', justifyContent: 'center', padding: 24},
  deckEmptyText: {fontFamily: FONT.serif, fontStyle: 'italic', fontSize: 12.5, color: T.textDim, textAlign: 'center', lineHeight: 12.5 * 1.75},
  // .wel-reg: mono 9, ls .18em, uppercase, dim
  reg: {fontFamily: FONT.mono, fontSize: 9, letterSpacing: 9 * 0.18, textTransform: 'uppercase', color: T.textFaint, paddingVertical: 8, paddingHorizontal: 10},
  regPlaceholder: {height: 34},
});
