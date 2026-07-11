/**
 * Archive surface (design_handoff_newsstand README §6; BACKEND.md §3).
 *
 * The reader's private archive: filed letters (bundles still on device), expired tombstones (bundle
 * swept, README §5), the per-publication subscription + pace controls (BACKEND.md §3), and the
 * device-only settings (retention/auto-download/onion-only/notify/newsstand-mode). Slides in from
 * the right over ~500ms. PRESENTATIONAL ONLY — every mutation is a callback prop; this component
 * owns no domain state, only view state (active tab + letters filter + the slide animation).
 */
import React, {useEffect, useRef, useState} from 'react';
import {
  Animated,
  Dimensions,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import type {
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

/** Pure, locale-free date formatter — fixed month array + UTC getters. e.g. "8 Jul 2026". */
function fmtDate(unixSeconds: number): string {
  const d = new Date(unixSeconds * 1000);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()] ?? ''} ${d.getUTCFullYear()}`;
}

/** 🧅 for onion-capable transports (onion/both), 🌐 for clearnet-only. */
function transportsGlyph(transports: Transport[]): string {
  return transports.some(t => t === 'onion' || t === 'both') ? '🧅' : '🌐';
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

const RETENTION_OPTIONS: {value: RetentionPref; label: string; seconds: number | null}[] = [
  {value: '1w', label: '1 week', seconds: 7 * 86400},
  {value: '1m', label: '1 month', seconds: 30 * 86400},
  {value: '6m', label: '6 months', seconds: 182 * 86400},
  {value: '1y', label: '1 year', seconds: 365 * 86400},
  {value: 'forever', label: 'Forever', seconds: null},
];

const {width: SCREEN_W} = Dimensions.get('window');
const H_PAD = 16;
const COL_GAP = 12;
const CELL_W = Math.floor((SCREEN_W - H_PAD * 2 - COL_GAP) / 2);
const COVER_H = Math.round((CELL_W * 4) / 3); // 3:4 aspect

/** A pill chip (filter / pace / retention). Selected → accent fill. */
function Chip({label, active, onPress}: {label: string; active: boolean; onPress: () => void}): React.JSX.Element {
  return (
    <Pressable onPress={onPress} style={[styles.chip, active && styles.chipActive]}>
      <Text style={[styles.chipText, active && styles.chipTextActive]} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

/** Tiny uppercase mono section label used in the Settings + pace rows. */
function CapsLabel({children}: {children: string}): React.JSX.Element {
  return <Text style={styles.capsLabel}>{children}</Text>;
}

/** A title/subtitle row with a trailing Switch. */
function ToggleRow(props: {
  title: string;
  subtitle?: string;
  value: boolean;
  onValueChange: (v: boolean) => void;
}): React.JSX.Element {
  const {title, subtitle, value, onValueChange} = props;
  return (
    <View style={styles.toggleRow}>
      <View style={styles.toggleText}>
        <Text style={styles.rowTitle}>{title}</Text>
        {subtitle ? <Text style={styles.rowSub}>{subtitle}</Text> : null}
      </View>
      <Switch
        value={value}
        onValueChange={onValueChange}
        trackColor={{true: T.accent, false: T.border}}
        thumbColor={T.text}
      />
    </View>
  );
}

export function Archive(props: ArchiveProps): React.JSX.Element {
  const {
    visible,
    onClose,
    letters,
    tombstones,
    publications,
    prefs,
    onSetSubscribed,
    onSetPace,
    onSetPrefs,
    onOpenLetter,
  } = props;

  const [tab, setTab] = useState<TabKey>('letters');
  const [filter, setFilter] = useState<string>('all'); // 'all' | 'onion' | 'clearnet' | <pubkey>
  const tx = useRef(new Animated.Value(SCREEN_W)).current;

  useEffect(() => {
    Animated.timing(tx, {
      toValue: visible ? 0 : SCREEN_W,
      duration: 500,
      useNativeDriver: true,
    }).start();
  }, [visible, tx]);

  const filedCount = letters.length + tombstones.length;

  const nameByPubkey = new Map<string, string>();
  for (const p of publications) {
    nameByPubkey.set(p.publication.pubkey, p.publication.name);
  }
  const nameFor = (pubkey: string, fallback?: string): string =>
    nameByPubkey.get(pubkey) ?? fallback ?? 'Unknown';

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
    if (filter === 'onion') {
      return it.kind === 'letter' && (it.letter.issue.transport === 'onion' || it.letter.issue.transport === 'both');
    }
    if (filter === 'clearnet') {
      return it.kind === 'letter' && it.letter.issue.transport === 'clearnet';
    }
    const pk = it.kind === 'letter' ? it.letter.issue.issuer : it.tomb.issuer;
    return pk === filter;
  };
  const visibleItems = gridItems.filter(matchesFilter);

  const renderLetters = (): React.JSX.Element => (
    <View>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.filterRow}>
        {filterChips.map(fc => (
          <Chip key={fc.value} label={fc.label} active={filter === fc.value} onPress={() => setFilter(fc.value)} />
        ))}
      </ScrollView>

      {visibleItems.length === 0 ? (
        <Text style={styles.emptyNote}>No letters here yet.</Text>
      ) : (
        <View style={styles.grid}>
          {visibleItems.map(it =>
            it.kind === 'letter' ? (
              <LetterCell
                key={it.letter.issue.id}
                letter={it.letter}
                name={nameFor(it.letter.issue.issuer, it.letter.issue.cover.params.org)}
                onOpen={() => onOpenLetter(it.letter.issue.id)}
              />
            ) : (
              <TombstoneCell key={it.tomb.id} tomb={it.tomb} name={nameFor(it.tomb.issuer)} />
            ),
          )}
        </View>
      )}
    </View>
  );

  const renderSubs = (): React.JSX.Element => (
    <View style={styles.section}>
      {publications.map(({publication, subscription, letterCount}) => (
        <SubBlock
          key={publication.pubkey}
          publication={publication}
          subscription={subscription}
          letterCount={letterCount}
          onSetSubscribed={onSetSubscribed}
          onSetPace={onSetPace}
        />
      ))}
      {publications.length === 0 ? <Text style={styles.emptyNote}>No publications yet.</Text> : null}
    </View>
  );

  const retention = RETENTION_OPTIONS.find(o => o.value === prefs.retention);
  const nowSec = Math.floor(Date.now() / 1000);
  const expiryExample =
    retention && retention.seconds != null
      ? `New downloads expire ${fmtDate(nowSec + retention.seconds)}.`
      : 'New downloads are kept until you delete them.';

  const renderSettings = (): React.JSX.Element => (
    <View style={styles.section}>
      <CapsLabel>App</CapsLabel>
      <ToggleRow
        title="Newsstand Mode"
        subtitle="Stiq opens straight into your newsstand — no community feed."
        value={prefs.nsMode}
        onValueChange={v => onSetPrefs({nsMode: v})}
      />

      <CapsLabel>Archive &amp; storage</CapsLabel>
      <Text style={styles.rowTitle}>Keep downloads for</Text>
      <View style={styles.chipWrap}>
        {RETENTION_OPTIONS.map(o => (
          <Chip
            key={o.value}
            label={o.label}
            active={prefs.retention === o.value}
            onPress={() => onSetPrefs({retention: o.value})}
          />
        ))}
      </View>
      <Text style={styles.rowSub}>{expiryExample}</Text>

      <ToggleRow
        title="Auto-download new letters"
        value={prefs.autodl}
        onValueChange={v => onSetPrefs({autodl: v})}
      />
      <ToggleRow
        title="Fetch over onion only"
        value={prefs.onionOnly}
        onValueChange={v => onSetPrefs({onionOnly: v})}
      />

      <CapsLabel>Alerts</CapsLabel>
      <ToggleRow
        title="New-letter notifications"
        subtitle="A quiet banner when the day's post arrives."
        value={prefs.notify}
        onValueChange={v => onSetPrefs({notify: v})}
      />

      <Text style={styles.footnote}>
        {letters.length} letters on device · settings live only on this phone.
      </Text>
    </View>
  );

  return (
    <Modal visible={visible} transparent animationType="none" onRequestClose={onClose}>
      <Animated.View style={[styles.panel, {transform: [{translateX: tx}]}]}>
        <View style={styles.header}>
          <Pressable onPress={onClose} hitSlop={12} style={styles.backBtn}>
            <Text style={styles.backGlyph}>‹</Text>
          </Pressable>
          <Text style={styles.headerTitle} numberOfLines={1}>
            Archive · {filedCount} letters filed
          </Text>
        </View>

        <View style={styles.tabRow}>
          {TABS.map(t => (
            <Pressable key={t.key} onPress={() => setTab(t.key)} style={[styles.tab, tab === t.key && styles.tabActive]}>
              <Text style={[styles.tabText, tab === t.key && styles.tabTextActive]}>{t.label}</Text>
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

/** A live filed letter — tappable cover thumb + caption/date, with an "unsubscribed" flag. */
function LetterCell(props: {letter: ArchiveLetter; name: string; onOpen: () => void}): React.JSX.Element {
  const {letter, name, onOpen} = props;
  const {issue, filedAt, unsubscribed} = letter;
  return (
    <Pressable style={styles.cell} onPress={onOpen}>
      <Cover cover={issue.cover} width={CELL_W} height={COVER_H} />
      <Text style={styles.caption} numberOfLines={1}>
        {name} · {issue.label}
      </Text>
      <Text style={styles.cellDate}>{fmtDate(filedAt)}</Text>
      {unsubscribed ? <Text style={styles.unsubFlag}>unsubscribed</Text> : null}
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
        <Text style={styles.tombTitle} numberOfLines={3}>
          {tomb.title}
        </Text>
      </View>
      <Text style={styles.caption} numberOfLines={1}>
        {name}
      </Text>
      <Text style={styles.cellDate}>expired {fmtDate(tomb.expiredAt)}</Text>
    </View>
  );
}

/** One publication block in the Subscriptions tab. Subscribed → shows the UPDATES pace row. */
function SubBlock(props: {
  publication: Publication;
  subscription: Subscription;
  letterCount: number;
  onSetSubscribed: (pubkey: string, subscribed: boolean) => void;
  onSetPace: (pubkey: string, pace: Pace) => void;
}): React.JSX.Element {
  const {publication, subscription, letterCount, onSetSubscribed, onSetPace} = props;
  const {pubkey, name, cadence, transports, spine} = publication;
  const {subscribed, pace} = subscription;
  return (
    <View style={[styles.subBlock, !subscribed && styles.subBlockDim]}>
      <View style={styles.subRow}>
        <View style={[styles.subThumb, {backgroundColor: spine ?? T.border}]} />
        <View style={styles.subMeta}>
          <Text style={styles.rowTitle} numberOfLines={1}>
            {name}
          </Text>
          <Text style={styles.rowSub} numberOfLines={1}>
            publishes {cadence} · {transportsGlyph(transports)} · {letterCount} letters
          </Text>
        </View>
        <Switch
          value={subscribed}
          onValueChange={v => onSetSubscribed(pubkey, v)}
          trackColor={{true: T.accent, false: T.border}}
          thumbColor={T.text}
        />
      </View>
      {subscribed ? (
        <View style={styles.paceRow}>
          <CapsLabel>Updates</CapsLabel>
          <View style={styles.paceChips}>
            {PACE_OPTIONS.map(o => (
              <Chip key={o.value} label={o.label} active={pace === o.value} onPress={() => onSetPace(pubkey, o.value)} />
            ))}
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  panel: {flex: 1, backgroundColor: T.bg},
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingTop: 44,
    paddingBottom: 12,
    paddingHorizontal: H_PAD,
  },
  backBtn: {width: 32, height: 32, alignItems: 'center', justifyContent: 'center', marginLeft: -6},
  backGlyph: {color: T.text, fontSize: 30, lineHeight: 32, marginTop: -4},
  headerTitle: {color: T.text, fontSize: 18, fontFamily: FONT.serif, fontWeight: '600', flex: 1},

  tabRow: {flexDirection: 'row', paddingHorizontal: H_PAD, gap: 8, marginBottom: 6},
  tab: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: RADIUS.pill,
    backgroundColor: T.surface,
    borderWidth: 1,
    borderColor: T.border,
  },
  tabActive: {backgroundColor: T.accentSoft, borderColor: T.accent},
  tabText: {color: T.textDim, fontSize: 13, fontWeight: '600'},
  tabTextActive: {color: T.text},

  scrollBody: {paddingHorizontal: H_PAD, paddingTop: 8, paddingBottom: 48},
  section: {gap: 4},

  filterRow: {gap: 8, paddingVertical: 8, paddingRight: H_PAD},
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: RADIUS.chip,
    backgroundColor: T.surface,
    borderWidth: 1,
    borderColor: T.border,
  },
  chipActive: {backgroundColor: T.accent, borderColor: T.accent},
  chipText: {color: T.textDim, fontSize: 12, fontWeight: '500'},
  chipTextActive: {color: '#ffffff'},
  chipWrap: {flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8, marginBottom: 4},

  grid: {flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between'},
  cell: {width: CELL_W, marginBottom: 18},
  caption: {color: T.text, fontSize: 12, fontWeight: '600', marginTop: 8},
  cellDate: {color: T.textFaint, fontSize: 11, marginTop: 2, fontFamily: FONT.mono},
  unsubFlag: {color: T.warning, fontSize: 11, marginTop: 2, fontWeight: '600'},

  tombCell: {opacity: 0.55},
  tombArt: {
    width: CELL_W,
    height: COVER_H,
    borderRadius: 10,
    backgroundColor: T.surfaceAlt,
    borderWidth: 1,
    borderColor: T.borderLight,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 12,
  },
  tombGlyph: {color: T.textFaint, fontSize: 26, marginBottom: 8},
  tombTitle: {color: T.textDim, fontSize: 13, fontFamily: FONT.serif, textAlign: 'center'},

  subBlock: {
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: T.border,
  },
  subBlockDim: {opacity: 0.45},
  subRow: {flexDirection: 'row', alignItems: 'center'},
  subThumb: {width: 40, height: 54, borderRadius: 6, marginRight: 12},
  subMeta: {flex: 1, paddingRight: 12},
  paceRow: {marginTop: 12, marginLeft: 53},
  paceChips: {flexDirection: 'row', gap: 8, marginTop: 6},

  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: T.border,
  },
  toggleText: {flex: 1, paddingRight: 12},
  rowTitle: {color: T.text, fontSize: 15, fontWeight: '600'},
  rowSub: {color: T.textDim, fontSize: 12, marginTop: 4, lineHeight: 17},

  capsLabel: {
    color: T.textFaint,
    fontSize: 10,
    letterSpacing: 1.5,
    textTransform: 'uppercase',
    fontFamily: FONT.mono,
    marginTop: 18,
    marginBottom: 2,
  },
  footnote: {color: T.textFaint, fontSize: 11, marginTop: 22, fontFamily: FONT.mono, lineHeight: 16},
  emptyNote: {color: T.textDim, fontSize: 13, paddingVertical: 24, textAlign: 'center'},
});
