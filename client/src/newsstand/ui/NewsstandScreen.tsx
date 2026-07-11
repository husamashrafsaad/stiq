/**
 * NewsstandScreen — the container that wires the coordinator to the screens
 * (NEWSSTAND_ARCHITECTURE.md §6, §10). Self-contained: it owns its coordinator (built from the
 * app's SecureStorage), so it needs almost no props threaded through AppShell.
 *
 * Navigation is local: home (welcome/fan-hero) → stand → reading, with details + archive as
 * overlays. It enforces the consumer disciplines via the coordinator (ready-gate, no fetch on open).
 */
import React from 'react';
import {StyleSheet, Text, View} from 'react-native';
import type {SecureStorage} from '../../keys/keystore';
import {NewsstandStore} from '../store';
import {NewsstandCoordinator} from '../coordinator';
import {FixtureIssueSource, type IssueSource} from '../source';
import {MemoryBundleStore, type BundleStore} from '../bundleStore';
import {createNativeBundleStore} from '../nativeBundle';
import type {BundleProgress, Issue, NewsstandPrefs, Pace, Publication, Subscription, Tombstone} from '../types';
import {NewsstandHome} from './NewsstandHome';
import {Stand, type StandSlotView} from './Stand';
import {DetailsSheet} from './DetailsSheet';
import {Archive, type ArchiveLetter, type ArchivePublication} from './Archive';
import {ReadingView} from './ReadingView';
import {T} from './tokens';

export interface NewsstandScreenProps {
  storage: SecureStorage;
  joined: boolean;
  /** Optional override (production wires a Tor source; default is the fixture source). */
  source?: IssueSource;
  onRegisterCommunity?: () => void;
  /** For Newsstand-Mode users: leave the newsstand back to the community feed. */
  onExitToFeed?: () => void;
  /** Live Newsstand-Mode toggle: the container reports nsMode changes so the app re-routes at once. */
  onNsModeChange?: (on: boolean) => void;
}

type ViewName = 'home' | 'stand' | 'reading';

interface Snapshot {
  slots: StandSlotView[];
  publications: Publication[];
  subscriptions: Record<string, Subscription>;
  prefs: NewsstandPrefs;
  tombstones: Tombstone[];
  letters: ArchiveLetter[];
  archivePubs: ArchivePublication[];
}

const EMPTY_SNAPSHOT: Snapshot = {
  slots: [],
  publications: [],
  subscriptions: {},
  prefs: {retention: '1m', autodl: true, onionOnly: false, notify: true, nsMode: false},
  tombstones: [],
  letters: [],
  archivePubs: [],
};

export function NewsstandScreen(props: NewsstandScreenProps): React.JSX.Element {
  const nowRef = React.useRef(Math.floor(Date.now() / 1000));
  const coordRef = React.useRef<NewsstandCoordinator | null>(null);
  const [snap, setSnap] = React.useState<Snapshot>(EMPTY_SNAPSHOT);
  const [view, setView] = React.useState<ViewName>('home');
  const [standIndex, setStandIndex] = React.useState(0);
  const [detailsId, setDetailsId] = React.useState<string | null>(null);
  const [archiveOpen, setArchiveOpen] = React.useState(false);
  const [readingId, setReadingId] = React.useState<string | null>(null);
  // Disk-aware readiness for the reading view: open() returns the on-disk Issue when its bundle is
  // present, so an archived letter opens correctly after a relaunch (audit M2).
  const [readingReady, setReadingReady] = React.useState(false);
  // §6 first-visit gesture hints — shown the first time the stand is entered this session.
  const [firstVisit, setFirstVisit] = React.useState(false);
  const standEntered = React.useRef(false);
  // Quiet in-app "new letters" banner (BACKEND §6). Only letters that arrive AFTER init settles are
  // announced — never the first load or the sync + auto-subscribe storm — and only when notify is on.
  const seenSlotIds = React.useRef<Set<string>>(new Set());
  const initDone = React.useRef(false);
  const [banner, setBanner] = React.useState<string | null>(null);

  const storeRef = React.useRef<NewsstandStore | null>(null);
  // Build the coordinator + its store ONCE, sharing the SAME store for reads and writes. A second
  // NewsstandStore keeps its own memo that the coordinator's writes never invalidate, so subscription
  // and pace changes would never surface in the UI (audit M1).
  if (coordRef.current === null) {
    const store = new NewsstandStore(props.storage);
    const bundles: BundleStore = createNativeBundleStore() ?? new MemoryBundleStore();
    const src = props.source ?? new FixtureIssueSource();
    storeRef.current = store;
    coordRef.current = new NewsstandCoordinator(src, store, bundles);
  }
  const coord = coordRef.current;
  const store = storeRef.current!;

  const refresh = React.useCallback(async () => {
    const now = nowRef.current;
    const [slotList, publications, subscriptions, prefs, tombstones, issues, readSet, readAt] = await Promise.all([
      coord.stand(now),
      store.publications(),
      store.subscriptions(),
      store.prefs(),
      store.tombstones(),
      store.issues(),
      store.readSet(),
      store.readAt(),
    ]);

    const slots: StandSlotView[] = await Promise.all(
      slotList.map(async s => ({publication: s.publication, issue: s.issue, progress: await coord.progressOf(s.issue.id)})),
    );

    // Filed letters still on device (bundle may still be present until retention sweeps it).
    const letters: ArchiveLetter[] = [];
    for (const issue of issues) {
      if (readSet.has(issue.id)) {
        letters.push({
          issue,
          filedAt: readAt[issue.id] ?? issue.publishedAt,
          unsubscribed: subscriptions[issue.issuer]?.subscribed === false,
        });
      }
    }

    // Newest issue per publication → the tiny subs-row cover thumb (app.js `.sub-cov`).
    const newestByPub = new Map<string, Issue>();
    for (const i of [...issues].sort((a, b) => b.publishedAt - a.publishedAt)) {
      if (!newestByPub.has(i.issuer)) {newestByPub.set(i.issuer, i);}
    }
    const archivePubs: ArchivePublication[] = publications.map(publication => ({
      publication,
      subscription: subscriptions[publication.pubkey] ?? {subscribed: false, pace: 'latest'},
      letterCount: issues.filter(i => i.issuer === publication.pubkey).length,
      sampleCover: newestByPub.get(publication.pubkey)?.cover,
    }));

    // Quiet banner: announce only letters that appeared AFTER init settled — never the first load or
    // the sync + auto-subscribe refresh storm (initDone flips only after coord.init(), audit M4).
    const ids = slots.map(s => s.issue.id);
    if (initDone.current && prefs.notify) {
      const fresh = ids.filter(id => !seenSlotIds.current.has(id));
      if (fresh.length > 0) {
        setBanner(fresh.length === 1 ? 'A new letter arrived' : `${fresh.length} new letters arrived`);
      }
    }
    seenSlotIds.current = new Set(ids);

    setSnap({slots, publications, subscriptions, prefs, tombstones, letters, archivePubs});
  }, [coord, store]);

  // Auto-dismiss the quiet banner after a short beat.
  React.useEffect(() => {
    if (banner === null) {return;}
    const t = setTimeout(() => setBanner(null), 3200);
    return () => clearTimeout(t);
  }, [banner]);

  // Init + subscribe to coordinator changes.
  React.useEffect(() => {
    let alive = true;
    const unsub = coord.onChange(() => {
      if (alive) {void refresh();}
    });
    (async () => {
      await coord.syncManifests();
      // Deniability default: a fresh reader with no subscriptions gets every known publication so the
      // stand is immediately useful. A real directory source would make this opt-in.
      const subs = await store.subscriptions();
      if (Object.keys(subs).length === 0) {
        for (const p of await store.publications()) {
          await coord.setSubscribed(p.pubkey, true);
        }
      }
      await coord.init(nowRef.current);
      if (alive) {
        await refresh();
        initDone.current = true; // from here on, new slots are genuinely new arrivals (audit M4)
      }
    })();
    return () => {
      alive = false;
      unsub();
    };
  }, [coord, store, refresh]);

  const currentSlot = snap.slots[standIndex];
  const detailsSlot = detailsId ? snap.slots.find(s => s.issue.id === detailsId) ?? null : null;
  const readingIssue: Issue | undefined = readingId
    ? snap.slots.find(s => s.issue.id === readingId)?.issue ?? snap.letters.find(l => l.issue.id === readingId)?.issue
    : undefined;
  const readingProgress: BundleProgress | undefined = readingId
    ? snap.slots.find(s => s.issue.id === readingId)?.progress
    : undefined;

  const openIssue = async (issueId: string) => {
    const issue = await coord.open(issueId); // null when not ready — never fetches
    // Disk-aware readiness: open() returns the on-disk Issue when its bundle is present, so an
    // archived letter (not a stand slot, no live progress) opens after a relaunch (audit M2). A
    // not-ready stand slot still flips ready later via readingProgress (prefetch → onChange).
    setReadingReady(issue !== null);
    setReadingId(issueId);
    setView('reading');
  };

  const fileIssue = async (issueId: string) => {
    await coord.file(issueId, nowRef.current);
    setDetailsId(null);
    setStandIndex(0);
  };

  // ── Render ──────────────────────────────────────────────────────────────────────────────────

  if (view === 'reading' && readingId) {
    return (
      <ReadingView
        issueId={readingId}
        entry={readingIssue?.bundle.entry}
        ready={readingReady || readingProgress?.state === 'ready'}
        progress={readingProgress}
        onExit={() => {
          setReadingId(null);
          setView(snap.slots.length ? 'stand' : 'home');
        }}
      />
    );
  }

  return (
    <View style={styles.root}>
      {!!banner && view !== 'reading' && (
        <View style={styles.banner} pointerEvents="none">
          <Text style={styles.bannerText}>✉ {banner}</Text>
        </View>
      )}
      {view === 'home' && (
        <NewsstandHome
          slots={snap.slots}
          now={nowRef.current}
          joined={props.joined}
          onOpenStand={() => {
            setStandIndex(0);
            setView('stand');
            if (!standEntered.current) {
              standEntered.current = true;
              setFirstVisit(true); // §6 gesture-hint pills on the first stand entry this session (S3)
            }
          }}
          onRegisterCommunity={props.onRegisterCommunity}
        />
      )}

      {view === 'stand' && (
        <Stand
          slots={snap.slots}
          index={Math.min(standIndex, Math.max(0, snap.slots.length - 1))}
          onIndexChange={setStandIndex}
          onOpen={openIssue}
          onFile={fileIssue}
          onDetails={id => setDetailsId(id)}
          onExit={() => {
            if (props.onExitToFeed && props.joined) {props.onExitToFeed();}
            else {setView('home');}
          }}
          onBrowseArchive={() => setArchiveOpen(true)}
          firstVisit={firstVisit}
        />
      )}

      <DetailsSheet
        slot={detailsSlot ? {publication: detailsSlot.publication, issue: detailsSlot.issue} : null}
        letterIndex={detailsSlot ? snap.slots.indexOf(detailsSlot) + 1 : 0}
        letterTotal={snap.slots.length}
        relayCount={detailsSlot?.publication.relays?.length ?? 1}
        archiveCount={snap.letters.length + snap.tombstones.length}
        onFile={fileIssue}
        onClose={() => setDetailsId(null)}
        onManageSubscriptions={() => {
          setDetailsId(null);
          setArchiveOpen(true);
        }}
        onOpenArchive={() => {
          setDetailsId(null);
          setArchiveOpen(true);
        }}
      />

      <Archive
        visible={archiveOpen}
        onClose={() => setArchiveOpen(false)}
        letters={snap.letters}
        tombstones={snap.tombstones}
        publications={snap.archivePubs}
        prefs={snap.prefs}
        onSetSubscribed={(pubkey, subscribed) => void coord.setSubscribed(pubkey, subscribed)}
        onSetPace={(pubkey, pace: Pace) => void coord.setPace(pubkey, pace)}
        onSetPrefs={patch =>
          void store.setPrefs(patch).then(() => {
            // A live Newsstand-Mode change re-routes the app immediately (handoff §8).
            if (patch.nsMode !== undefined) {props.onNsModeChange?.(patch.nsMode);}
            return refresh();
          })
        }
        onOpenLetter={id => {
          setArchiveOpen(false);
          void openIssue(id);
        }}
      />

      {/* silence unused warning for currentSlot in future gesture wiring */}
      {currentSlot ? null : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: T.bg},
  banner: {
    position: 'absolute',
    top: 52,
    alignSelf: 'center',
    zIndex: 50,
    backgroundColor: 'rgba(28,28,30,0.96)',
    borderWidth: 1,
    borderColor: 'rgba(79,142,236,0.5)',
    borderRadius: 12,
    paddingHorizontal: 16,
    paddingVertical: 9,
  },
  bannerText: {color: T.text, fontSize: 13},
});
