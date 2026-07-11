/**
 * Archive surface — a token-for-token port of the prototype's `renderArchive`
 * (design_files/newsstand/app.js) + `.ar-*`/`.sub-*`/`.set-*`/`.switch` (Prototype.html).
 *
 * The reader's private archive: filed letters (bundles still on device) + expired tombstones
 * (bundle swept, README §5), the per-publication subscription + pace controls, and the device-only
 * settings. Slides in from the right (~500ms). PRESENTATIONAL ONLY — every mutation is a callback
 * prop; this owns no domain state, only view state (active tab + letters filter + the slide anim).
 * Every `.ar-note`/settings copy string is copied verbatim from app.js.
 */
import React, {useEffect, useRef, useState} from 'react';
import {
  Animated,
  Dimensions,
  Easing,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import type {
  Cover as CoverData,
  Issue,
  NewsstandPrefs,
  Pace,
  Publication,
  RetentionPref,
  Subscription,
  Tombstone,
  Transport,
} from '../types';
import {Cover} from './Cover';
import {FONT, RADIUS, T} from './tokens';

/** A filed letter still on device (its verified bundle is present, so it can be re-read). */
export interface ArchiveLetter {
  issue: Issue;
  filedAt: number;
  unsubscribed?: boolean;
}

/** One publication row for the Subscriptions tab (publication + local sub record + filed count). */
export interface ArchivePublication {
  publication: Publication;
  subscription: Subscription;
  letterCount: number;
  /** Newest known issue's cover for the tiny subs-row thumb (app.js `.sub-cov`). */
  sampleCover?: CoverData;
}

export interface ArchiveProps {
  visible: boolean;
  onClose: () => void;
  letters: ArchiveLetter[];
  tombstones: Tombstone[];
  publications: ArchivePublication[];
  prefs: NewsstandPrefs;
  onSetSubscribed: (pubkey: string, subscribed: boolean) => void;
  onSetPace: (pubkey: string, pace: Pace) => void;
  onSetPrefs: (patch: Partial<NewsstandPrefs>) => void;
  onOpenLetter: (issueId: string) => void;
}

type TabKey = 'letters' | 'subs' | 'settings';

/** A cell in the Letters grid: either a live filed letter or a swept tombstone. */
type GridItem =
  | {kind: 'letter'; letter: ArchiveLetter}
  | {kind: 'tomb'; tomb: Tombstone};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
const DAY = 86400;

/** Pure, locale-free date formatter — fixed month array + UTC getters. e.g. "8 Jul 2026". */
function fmtDate(unixSeconds: number): string {
  const d = new Date(unixSeconds * 1000);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()] ?? ''} ${d.getUTCFullYear()}`;
}
/** Date without the year — the Letters-card "expires 8 Jan" form (app.js `.replace(/ \d{4}$/,'')`). */
function fmtDateNoYear(unixSeconds: number): string {
  const d = new Date(unixSeconds * 1000);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()] ?? ''}`;
}

/** 🧅 onion / 🌐 clearnet, with the word (prototype `transportChip`). */
function transportChip(transports: Transport[]): string {
  return transports.some(t => t === 'onion' || t === 'both') ? '🧅 onion' : '🌐 clearnet';
}

const TABS: {key: TabKey; label: string}[] = [
  {key: 'letters', label: 'Letters'},
  {key: 'subs', label: 'Subscriptions'},
  {key: 'settings', label: 'Settings'},
];

const PACE_OPTIONS: {value: Pace; label: string}[] = [
  {value: 'latest', label: 'Latest'},
  {value: 'weekly', label: 'Weekly'},
  {value: 'monthly', label: 'Monthly'},
];

// app.js RETENTIONS (kept exact so the expiry example date matches the prototype).
const RETENTION_OPTIONS: {value: RetentionPref; label: string; seconds: number | null}[] = [
  {value: '1w', label: '1 week', seconds: 7 * DAY},
  {value: '1m', label: '1 month', seconds: 31 * DAY},
  {value: '6m', label: '6 months', seconds: 183 * DAY},
  {value: '1y', label: '1 year', seconds: 365 * DAY},
  {value: 'forever', label: 'Forever', seconds: null},
];

const {width: SCREEN_W} = Dimensions.get('window');
const H_PAD = 16;
const COL_GAP = 14;
const CELL_W = Math.floor((SCREEN_W - H_PAD * 2 - COL_GAP) / 2);
const COVER_H = Math.round((CELL_W * 4) / 3); // 3:4 aspect
const EASE = Easing.bezier(0.3, 0.72, 0, 1);

/** The prototype `.switch` — 46×27 track, 22 thumb sliding 19px; accent track when on. */
function Toggle({value, onValueChange, label}: {value: boolean; onValueChange: (v: boolean) => void; label?: string}): React.JSX.Element {
  const a = useRef(new Animated.Value(value ? 1 : 0)).current;
  useEffect(() => {
    Animated.timing(a, {toValue: value ? 1 : 0, duration: 250, easing: EASE, useNativeDriver: false}).start();
  }, [value, a]);
  const bg = a.interpolate({inputRange: [0, 1], outputRange: [T.borderLight, T.accent]});
  const tx = a.interpolate({inputRange: [0, 1], outputRange: [0, 19]});
  return (
    <Pressable onPress={() => onValueChange(!value)} accessibilityRole="switch" accessibilityState={{checked: value}} accessibilityLabel={label} hitSlop={6}>
      <Animated.View style={[styles.switch, {backgroundColor: bg}]}>
        <Animated.View style={[styles.switchThumb, {transform: [{translateX: tx}]}]} />
      </Animated.View>
    </Pressable>
  );
}

/** A pill chip (filter / pace / retention). `small` = the 12px pace chips. */
function Chip({label, active, onPress, small}: {label: string; active: boolean; onPress: () => void; small?: boolean}): React.JSX.Element {
  return (
    <Pressable onPress={onPress} style={[styles.chip, small && styles.chipSmall, active && styles.chipActive]}>
      <Text style={[styles.chipText, small && styles.chipTextSmall, active && styles.chipTextActive]} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

/** Tiny uppercase mono section label (`.set-lbl` / `.sub-pace .pl`). */
function CapsLabel({children, style}: {children: string; style?: object}): React.JSX.Element {
  return <Text style={[styles.capsLabel, style]}>{children}</Text>;
}

/** A title/subtitle row with a trailing switch (`.sub-row` in the settings groups). `divider` draws
 *  the .sub-row bottom border (all but the last sub-row in a set-grp). Title is .sub-b b (14.5). */
function ToggleRow(props: {title: string; subtitle?: string; value: boolean; onValueChange: (v: boolean) => void; divider?: boolean}): React.JSX.Element {
  const {title, subtitle, value, onValueChange, divider} = props;
  return (
    <View style={[styles.subRow, divider && styles.rowDivider]}>
      <View style={styles.subMeta}>
        <Text style={styles.toggleTitle}>{title}</Text>
        {subtitle ? <Text style={styles.rowSub}>{subtitle}</Text> : null}
      </View>
      <Toggle value={value} onValueChange={onValueChange} label={title} />
    </View>
  );
}

export function Archive(props: ArchiveProps): React.JSX.Element {
  const {visible, onClose, letters, tombstones, publications, prefs, onSetSubscribed, onSetPace, onSetPrefs, onOpenLetter} = props;

  const [tab, setTab] = useState<TabKey>('letters');
  const [filter, setFilter] = useState<string>('all'); // 'all' | 'onion' | 'clearnet' | <pubkey>
  const tx = useRef(new Animated.Value(SCREEN_W)).current;

  useEffect(() => {
    Animated.timing(tx, {toValue: visible ? 0 : SCREEN_W, duration: 500, easing: EASE, useNativeDriver: true}).start();
  }, [visible, tx]);

  const filedCount = letters.length + tombstones.length;
  const retention = RETENTION_OPTIONS.find(o => o.value === prefs.retention);
  const retentionSeconds = retention?.seconds ?? null;

  const nameByPubkey = new Map<string, string>();
  for (const p of publications) {
    nameByPubkey.set(p.publication.pubkey, p.publication.name);
  }
  const nameFor = (pubkey: string, fallback?: string): string => nameByPubkey.get(pubkey) ?? fallback ?? 'Unknown';

  const filterChips: {value: string; label: string}[] = [
    {value: 'all', label: 'All'},
    {value: 'onion', label: '🧅 onion'},
    {value: 'clearnet', label: '🌐 clearnet'},
    ...publications.map(p => ({value: p.publication.pubkey, label: p.publication.name})),
  ];

  const gridItems: GridItem[] = [
    ...letters.map((l): GridItem => ({kind: 'letter', letter: l})),
    ...tombstones.map((t): GridItem => ({kind: 'tomb', tomb: t})),
  ].sort((a, b) => itemTs(b) - itemTs(a));

  const matchesFilter = (it: GridItem): boolean => {
    if (filter === 'all') {return true;}
    if (filter === 'onion') {return it.kind === 'letter' && (it.letter.issue.transport === 'onion' || it.letter.issue.transport === 'both');}
    if (filter === 'clearnet') {return it.kind === 'letter' && it.letter.issue.transport === 'clearnet';}
    const pk = it.kind === 'letter' ? it.letter.issue.issuer : it.tomb.issuer;
    return pk === filter;
  };
  const visibleItems = gridItems.filter(matchesFilter);

  // ── Letters tab ───────────────────────────────────────────────────────────────────────────────
  const lettersNote =
    prefs.retention === 'forever'
      ? 'Your stand carries one letter per publication — the one they mark most important within your pace. Everything you file lands here.'
      : `Your stand carries one letter per publication — the one they mark most important within your pace. Everything you file lands here, kept for ${retention?.label.toLowerCase()}.`;

  const renderLetters = (): React.JSX.Element => (
    <View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
        {filterChips.map(fc => (
          <Chip key={fc.value} label={fc.label} active={filter === fc.value} onPress={() => setFilter(fc.value)} />
        ))}
      </ScrollView>

      {visibleItems.length === 0 ? (
        <Text style={styles.arNone}>Nothing filed under that yet.</Text>
      ) : (
        <View style={styles.grid}>
          {visibleItems.map(it =>
            it.kind === 'letter' ? (
              <LetterCell
                key={it.letter.issue.id}
                letter={it.letter}
                name={nameFor(it.letter.issue.issuer, it.letter.issue.cover.params.org)}
                retentionSeconds={retentionSeconds}
                onOpen={() => onOpenLetter(it.letter.issue.id)}
              />
            ) : (
              <TombstoneCell key={it.tomb.id} tomb={it.tomb} name={nameFor(it.tomb.issuer)} />
            ),
          )}
        </View>
      )}
      <Text style={styles.arNote}>{lettersNote}</Text>
    </View>
  );

  // ── Subscriptions tab ─────────────────────────────────────────────────────────────────────────
  const renderSubs = (): React.JSX.Element => (
    <View>
      {publications.map(pub => (
        <SubBlock key={pub.publication.pubkey} pub={pub} onSetSubscribed={onSetSubscribed} onSetPace={onSetPace} />
      ))}
      {publications.length === 0 ? <Text style={styles.arNone}>No publications yet.</Text> : null}
      <Text style={styles.arNote}>
        Pick a pace per publication — at Weekly or Monthly only the letter they mark most important for that stretch reaches your stand. Latest delivers every letter, uncapped. What&apos;s already filed stays yours.
      </Text>
    </View>
  );

  // ── Settings tab ──────────────────────────────────────────────────────────────────────────────
  const nowSec = Math.floor(Date.now() / 1000);
  const keepDesc =
    prefs.retention === 'forever'
      ? 'Filed letters stay on this device until you remove them.'
      : `Downloads are removed after this long. A letter filed today expires ${fmtDate(nowSec + (retentionSeconds ?? 0))}.`;

  const renderSettings = (): React.JSX.Element => (
    <View>
      <View style={styles.setGrp}>
        <CapsLabel>App</CapsLabel>
        <ToggleRow
          title="Newsstand Mode"
          subtitle="Stiq opens straight into your newsstand — no community feed."
          value={prefs.nsMode}
          onValueChange={v => onSetPrefs({nsMode: v})}
        />
      </View>

      <View style={styles.setGrp}>
        <CapsLabel>Archive &amp; storage</CapsLabel>
        <View style={styles.setB}>
          <Text style={styles.rowTitle}>Keep downloads for</Text>
          <Text style={styles.setBDesc}>{keepDesc}</Text>
        </View>
        <View style={styles.seg}>
          {RETENTION_OPTIONS.map(o => (
            <Chip key={o.value} label={o.label} active={prefs.retention === o.value} onPress={() => onSetPrefs({retention: o.value})} />
          ))}
        </View>
        <ToggleRow divider title="Auto-download new letters" subtitle="Fetch issues in the background as they arrive." value={prefs.autodl} onValueChange={v => onSetPrefs({autodl: v})} />
        <ToggleRow title="Fetch over onion only" subtitle="Skip clearnet relays entirely, even when slower." value={prefs.onionOnly} onValueChange={v => onSetPrefs({onionOnly: v})} />
      </View>

      <View style={[styles.setGrp, styles.setGrpLast]}>
        <CapsLabel>Alerts</CapsLabel>
        <ToggleRow title="New-letter notifications" subtitle="A quiet banner when the day's post arrives." value={prefs.notify} onValueChange={v => onSetPrefs({notify: v})} />
      </View>

      <Text style={styles.arNote}>
        {letters.length} letter{letters.length === 1 ? '' : 's'} on device · settings live only on this phone.
      </Text>
    </View>
  );

  return (
    <Modal visible={visible} transparent animationType="none" onRequestClose={onClose}>
      <Animated.View style={[styles.panel, {transform: [{translateX: tx}]}]}>
        {/* .ar-hd — back ‹ + two-line title */}
        <View style={styles.header}>
          <Pressable onPress={onClose} hitSlop={12} style={styles.backBtn}>
            <Text style={styles.backGlyph}>‹</Text>
          </Pressable>
          <View>
            <Text style={styles.headerTitle}>Archive</Text>
            <Text style={styles.headerSub}>{filedCount} letter{filedCount === 1 ? '' : 's'} filed</Text>
          </View>
        </View>

        {/* .ar-tabs — full-width underline tabs */}
        <View style={styles.tabRow}>
          {TABS.map(t => (
            <Pressable key={t.key} onPress={() => setTab(t.key)} style={styles.tab}>
              <Text style={[styles.tabText, tab === t.key && styles.tabTextActive]}>{t.label}</Text>
              <View style={[styles.tabUnderline, tab === t.key && styles.tabUnderlineActive]} />
            </Pressable>
          ))}
        </View>

        <ScrollView contentContainerStyle={styles.scrollBody} showsVerticalScrollIndicator={false}>
          {tab === 'letters' ? renderLetters() : null}
          {tab === 'subs' ? renderSubs() : null}
          {tab === 'settings' ? renderSettings() : null}
        </ScrollView>
      </Animated.View>
    </Modal>
  );
}

/** Newest-first sort key for a grid item (filed date for letters, sweep date for tombstones). */
function itemTs(it: GridItem): number {
  return it.kind === 'letter' ? it.letter.filedAt : it.tomb.expiredAt;
}

/** A live filed letter — tappable cover thumb + caption/date/expiry, with an "unsubscribed" flag. */
function LetterCell(props: {letter: ArchiveLetter; name: string; retentionSeconds: number | null; onOpen: () => void}): React.JSX.Element {
  const {letter, name, retentionSeconds, onOpen} = props;
  const {issue, filedAt, unsubscribed} = letter;
  const expiry = retentionSeconds != null ? ` · expires ${fmtDateNoYear(filedAt + retentionSeconds)}` : '';
  return (
    <Pressable style={styles.cell} onPress={onOpen}>
      <View style={styles.arCov}>
        <Cover cover={issue.cover} width={CELL_W} height={COVER_H} size="sm" />
      </View>
      <Text style={styles.cellTitle} numberOfLines={1}>
        {name} · {issue.label}
      </Text>
      <Text style={styles.cellSub} numberOfLines={2}>
        {fmtDate(issue.publishedAt)}
        {expiry}
        {unsubscribed ? (
          <Text>
            {' · '}
            <Text style={styles.unsubFlag}>unsubscribed</Text>
          </Text>
        ) : null}
      </Text>
    </Pressable>
  );
}

/** An expired letter — bundle swept, so a dimmed placeholder card (no cover art to render). */
function TombstoneCell(props: {tomb: Tombstone; name: string}): React.JSX.Element {
  const {tomb, name} = props;
  return (
    <View style={[styles.cell, styles.tombCell]}>
      <View style={styles.tombArt}>
        <Text style={styles.tombGlyph}>✉</Text>
        <Text style={styles.tombTitle} numberOfLines={3}>{tomb.title}</Text>
      </View>
      <Text style={styles.cellTitle} numberOfLines={1}>{name}</Text>
      <Text style={styles.cellSub}>expired {fmtDateNoYear(tomb.expiredAt)}</Text>
    </View>
  );
}

/** One publication block in the Subscriptions tab. Subscribed → shows the UPDATES pace row. */
function SubBlock(props: {pub: ArchivePublication; onSetSubscribed: (pubkey: string, subscribed: boolean) => void; onSetPace: (pubkey: string, pace: Pace) => void}): React.JSX.Element {
  const {pub, onSetSubscribed, onSetPace} = props;
  const {publication, subscription, letterCount, sampleCover} = pub;
  const {pubkey, name, cadence, transports, spine} = publication;
  const {subscribed, pace} = subscription;
  return (
    <View style={styles.subBlock}>
      <View style={styles.subRow}>
        <View style={[styles.subCov, !subscribed && styles.dim]}>
          {sampleCover ? <Cover cover={sampleCover} width={40} height={54} size="xs" /> : <View style={{flex: 1, backgroundColor: spine ?? T.border}} />}
        </View>
        <View style={[styles.subMeta, !subscribed && styles.dim]}>
          <Text style={styles.subName} numberOfLines={1}>{name}</Text>
          <Text style={styles.rowSub} numberOfLines={1}>
            publishes {cadence} · {transportChip(transports)} · {letterCount} letter{letterCount === 1 ? '' : 's'}
          </Text>
        </View>
        <Toggle value={subscribed} onValueChange={v => onSetSubscribed(pubkey, v)} label={name} />
      </View>
      {subscribed ? (
        <View style={styles.subPace}>
          <CapsLabel style={styles.paceLbl}>Updates</CapsLabel>
          {PACE_OPTIONS.map(o => (
            <Chip key={o.value} small label={o.label} active={pace === o.value} onPress={() => onSetPace(pubkey, o.value)} />
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  panel: {flex: 1, backgroundColor: T.bg},
  // .ar-hd
  header: {flexDirection: 'row', alignItems: 'center', gap: 8, paddingTop: 44, paddingBottom: 8, paddingHorizontal: H_PAD},
  backBtn: {width: 36, height: 36, alignItems: 'center', justifyContent: 'center', marginLeft: -8},
  backGlyph: {color: T.textDim, fontSize: 26, lineHeight: 28, marginTop: -2},
  headerTitle: {color: T.text, fontSize: 21, fontFamily: FONT.serif, fontWeight: '700'},
  headerSub: {color: T.textFaint, fontSize: 11.5, marginTop: 1},

  // .ar-tabs — underline tabs
  tabRow: {flexDirection: 'row', borderBottomWidth: 1, borderBottomColor: T.border},
  tab: {flex: 1, alignItems: 'center', paddingTop: 11, paddingBottom: 0},
  tabText: {color: T.textDim, fontSize: 14, fontWeight: '600', paddingBottom: 10},
  tabTextActive: {color: T.text},
  tabUnderline: {height: 2.5, alignSelf: 'stretch', backgroundColor: 'transparent', marginBottom: -1},
  tabUnderlineActive: {backgroundColor: T.accent},

  scrollBody: {paddingHorizontal: H_PAD, paddingTop: 12, paddingBottom: 20},

  // Letters filters + grid
  filterRow: {gap: 8, paddingBottom: 4, paddingRight: H_PAD},
  grid: {flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between'},
  cell: {width: CELL_W, marginBottom: 14},
  arCov: {width: CELL_W, height: COVER_H, borderRadius: 10, overflow: 'hidden', borderWidth: 1, borderColor: T.border, shadowColor: '#000', shadowOpacity: 0.35, shadowRadius: 10, shadowOffset: {width: 0, height: 8}, elevation: 6},
  cellTitle: {color: T.text, fontSize: 12.5, fontWeight: '600', marginTop: 8},
  cellSub: {color: T.textFaint, fontSize: 11.5, marginTop: 2},
  unsubFlag: {color: T.warning},

  tombCell: {},
  tombArt: {width: CELL_W, height: COVER_H, borderRadius: 10, backgroundColor: T.surfaceAlt, borderWidth: 1, borderColor: T.borderLight, alignItems: 'center', justifyContent: 'center', padding: 12, opacity: 0.7},
  tombGlyph: {color: T.textFaint, fontSize: 26, marginBottom: 8},
  tombTitle: {color: T.textDim, fontSize: 13, fontFamily: FONT.serif, textAlign: 'center'},

  // .ar-none / .ar-note
  arNone: {paddingVertical: 40, textAlign: 'center', fontSize: 13.5, color: T.textFaint},
  arNote: {marginTop: 20, fontSize: 11.5, color: T.textFaint, lineHeight: 11.5 * 1.55, textAlign: 'center', paddingHorizontal: 12},

  // Subscriptions
  subBlock: {borderBottomWidth: 1, borderBottomColor: T.border},
  subRow: {flexDirection: 'row', alignItems: 'center', gap: 13, paddingVertical: 13},
  subCov: {width: 40, height: 54, borderRadius: 6, overflow: 'hidden', borderWidth: 1, borderColor: T.border},
  subMeta: {flex: 1},
  subName: {color: T.text, fontSize: 14.5, fontWeight: '600'},
  // .sub-b b (settings toggle rows) = 14.5; .set-b b (Keep-downloads label) = 14.
  toggleTitle: {color: T.text, fontSize: 14.5, fontWeight: '600'},
  rowTitle: {color: T.text, fontSize: 14, fontWeight: '600'},
  rowSub: {color: T.textFaint, fontSize: 12, marginTop: 3, lineHeight: 17},
  // .set-b i = 11.5 / lh 1.5 (the Keep-downloads description)
  setBDesc: {color: T.textFaint, fontSize: 11.5, marginTop: 3, lineHeight: 11.5 * 1.5},
  rowDivider: {borderBottomWidth: 1, borderBottomColor: T.border},
  dim: {opacity: 0.45},
  subPace: {flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 7, paddingBottom: 13, paddingLeft: 53},
  paceLbl: {marginTop: 0, marginBottom: 0, marginRight: 3, fontSize: 9.5, letterSpacing: 9.5 * 0.14},

  // Settings
  setGrp: {paddingBottom: 16, borderBottomWidth: 1, borderBottomColor: T.border},
  setGrpLast: {borderBottomWidth: 0}, // .set-grp:last-of-type has no bottom border
  setB: {marginTop: 4},
  seg: {flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10, marginBottom: 6},

  // .set-lbl / .sub-pace .pl — no font-family in the prototype (default UI sans), 700
  capsLabel: {color: T.textFaint, fontSize: 10.5, letterSpacing: 10.5 * 0.16, textTransform: 'uppercase', fontWeight: '700', marginTop: 14, marginBottom: 10},

  // Chips
  chip: {paddingHorizontal: 13, paddingVertical: 5, borderRadius: RADIUS.chip, backgroundColor: T.surface, borderWidth: 1, borderColor: T.border},
  chipSmall: {paddingHorizontal: 11, paddingVertical: 4},
  chipActive: {backgroundColor: T.accentSoft, borderColor: T.accent},
  chipText: {color: T.textDim, fontSize: 13.5, fontWeight: '500'},
  chipTextSmall: {fontSize: 12},
  chipTextActive: {color: '#fff'},

  // .switch
  switch: {width: 46, height: 27, borderRadius: 999, padding: 2.5, justifyContent: 'center'},
  switchThumb: {width: 22, height: 22, borderRadius: 11, backgroundColor: '#fff'},
});
