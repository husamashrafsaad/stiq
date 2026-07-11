/**
 * Newsstand local store (NEWSSTAND_ARCHITECTURE.md §3).
 *
 * Device-only, community-independent state — subscriptions, pace, read/filed history, prefs, known
 * publications + issues, and retention tombstones. Per BACKEND.md §7 NONE of this ever leaves the
 * device; the settings copy promises "settings live only on this phone."
 *
 * At rest this MUST be the hardware-backed SecureStorage (a SQLCipher-encrypted secure store), and
 * `clear()` is wired into the duress wipe (§3, AppRuntime) so a duress PIN leaves no reading dossier.
 *
 * Two blobs keep writes cheap: the small mutable STATE (subs/prefs/read/flags/tombstones) is
 * rewritten on every toggle; the larger ISSUES map is written only when manifests sync — so toggling
 * a subscription never rewrites issue data. Both are memoized (communityStore.ts pattern): the memo
 * makes repeat reads free and every mutation invalidates it, with storage the source of truth across
 * restarts.
 */
import type {SecureStorage} from '../keys/keystore';
import {
  DEFAULT_PREFS,
  type Issue,
  type NewsstandPrefs,
  type Pace,
  type Publication,
  type Subscription,
  type Tombstone,
} from './types';

const STATE_KEY = 'stiq.newsstand.state';
const ISSUES_KEY = 'stiq.newsstand.issues';

interface NewsstandState {
  version: 1;
  /** Per-publication subscription + pace, keyed by issuer pubkey. */
  subs: Record<string, Subscription>;
  prefs: NewsstandPrefs;
  /** Filed (read) issue ids. */
  read: string[];
  /** issue id → filed-at unix seconds (drives retention). */
  readAt: Record<string, number>;
  /** Known publications' metadata, keyed by pubkey. */
  publications: Record<string, Publication>;
  /** Retention tombstones for swept issues (archive "expired" cards). */
  tombstones: Tombstone[];
  /** First stand visit happened (collapses the doormat to the seal). */
  visited: boolean;
  /** The user belongs to a community (drives welcome-vs-feed copy). */
  joined: boolean;
  /** Reader-only boot flag (route.ts): browse the newsstand with zero community, no keys minted. */
  readerOnly: boolean;
}

function emptyState(): NewsstandState {
  return {
    version: 1,
    subs: {},
    prefs: {...DEFAULT_PREFS},
    read: [],
    readAt: {},
    publications: {},
    tombstones: [],
    visited: false,
    joined: false,
    readerOnly: false,
  };
}

export class NewsstandStore {
  constructor(private readonly storage: SecureStorage) {}

  private _state: NewsstandState | undefined;
  private _issues: Record<string, Issue> | undefined;

  private async state(): Promise<NewsstandState> {
    if (this._state !== undefined) {
      return this._state;
    }
    const raw = await this.storage.getItem(STATE_KEY);
    let s = emptyState();
    if (raw) {
      try {
        // Merge over defaults so a blob written by an older version gains new fields (self-healing).
        s = {...s, ...(JSON.parse(raw) as Partial<NewsstandState>), version: 1};
        s.prefs = {...DEFAULT_PREFS, ...s.prefs};
      } catch {
        s = emptyState();
      }
    }
    this._state = s;
    return s;
  }

  private async issuesMap(): Promise<Record<string, Issue>> {
    if (this._issues !== undefined) {
      return this._issues;
    }
    const raw = await this.storage.getItem(ISSUES_KEY);
    let m: Record<string, Issue> = {};
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as Record<string, Issue>;
        if (parsed && typeof parsed === 'object') {m = parsed;}
      } catch {
        m = {};
      }
    }
    this._issues = m;
    return m;
  }

  private async persistState(s: NewsstandState): Promise<void> {
    await this.storage.setItem(STATE_KEY, JSON.stringify(s));
    this._state = undefined; // invalidate: next read re-parses from storage (source of truth)
  }

  private async persistIssues(m: Record<string, Issue>): Promise<void> {
    await this.storage.setItem(ISSUES_KEY, JSON.stringify(m));
    this._issues = undefined;
  }

  // ── Subscriptions & pace ──────────────────────────────────────────────────────────────────

  async subscriptions(): Promise<Record<string, Subscription>> {
    return {...(await this.state()).subs};
  }

  async setSubscribed(pubkey: string, subscribed: boolean): Promise<void> {
    const s = {...(await this.state())};
    const existing = s.subs[pubkey];
    s.subs = {...s.subs, [pubkey]: {subscribed, pace: existing?.pace ?? 'latest'}};
    await this.persistState(s);
  }

  async setPace(pubkey: string, pace: Pace): Promise<void> {
    const s = {...(await this.state())};
    const existing = s.subs[pubkey];
    s.subs = {...s.subs, [pubkey]: {subscribed: existing?.subscribed ?? true, pace}};
    await this.persistState(s);
  }

  // ── Prefs ─────────────────────────────────────────────────────────────────────────────────

  async prefs(): Promise<NewsstandPrefs> {
    return {...(await this.state()).prefs};
  }

  async setPrefs(patch: Partial<NewsstandPrefs>): Promise<void> {
    const s = {...(await this.state())};
    s.prefs = {...s.prefs, ...patch};
    await this.persistState(s);
  }

  // ── Filing (the ONLY state transition; one-way) ─────────────────────────────────────────────

  async isFiled(id: string): Promise<boolean> {
    return (await this.state()).readAt[id] !== undefined;
  }

  async readSet(): Promise<Set<string>> {
    return new Set((await this.state()).read);
  }

  async readAt(): Promise<Record<string, number>> {
    return {...(await this.state()).readAt};
  }

  /** File an issue away at `now` (unix seconds). Idempotent — the earliest filing time wins. */
  async file(id: string, now: number): Promise<void> {
    const s = {...(await this.state())};
    if (s.readAt[id] !== undefined) {
      return;
    }
    s.read = [...s.read, id];
    s.readAt = {...s.readAt, [id]: now};
    await this.persistState(s);
  }

  // ── Publications ────────────────────────────────────────────────────────────────────────────

  async publications(): Promise<Publication[]> {
    return Object.values((await this.state()).publications);
  }

  async upsertPublication(pub: Publication): Promise<void> {
    const s = {...(await this.state())};
    s.publications = {...s.publications, [pub.pubkey]: pub};
    await this.persistState(s);
  }

  // ── Issues (verified manifests) ─────────────────────────────────────────────────────────────

  async issues(): Promise<Issue[]> {
    return Object.values(await this.issuesMap());
  }

  async issue(id: string): Promise<Issue | undefined> {
    return (await this.issuesMap())[id];
  }

  async putIssue(issue: Issue): Promise<void> {
    const m = {...(await this.issuesMap())};
    m[issue.id] = issue;
    await this.persistIssues(m);
  }

  /** Drop an issue's manifest (retention sweep, after the bundle is deleted and a tombstone kept). */
  async removeIssue(id: string): Promise<void> {
    const m = {...(await this.issuesMap())};
    if (m[id] === undefined) {
      return;
    }
    delete m[id];
    await this.persistIssues(m);
  }

  // ── Tombstones ──────────────────────────────────────────────────────────────────────────────

  async tombstones(): Promise<Tombstone[]> {
    return [...(await this.state()).tombstones];
  }

  async addTombstone(t: Tombstone): Promise<void> {
    const s = {...(await this.state())};
    if (s.tombstones.some(x => x.id === t.id)) {
      return;
    }
    s.tombstones = [...s.tombstones, t];
    await this.persistState(s);
  }

  // ── Flags ───────────────────────────────────────────────────────────────────────────────────

  async visited(): Promise<boolean> {
    return (await this.state()).visited;
  }

  async setVisited(v: boolean): Promise<void> {
    const s = {...(await this.state()), visited: v};
    await this.persistState(s);
  }

  async joined(): Promise<boolean> {
    return (await this.state()).joined;
  }

  async setJoined(v: boolean): Promise<void> {
    const s = {...(await this.state()), joined: v};
    await this.persistState(s);
  }

  async readerOnly(): Promise<boolean> {
    return (await this.state()).readerOnly;
  }

  async setReaderOnly(v: boolean): Promise<void> {
    const s = {...(await this.state()), readerOnly: v};
    await this.persistState(s);
  }

  // ── Duress / reset ──────────────────────────────────────────────────────────────────────────

  /** Wipe ALL newsstand state — invoked by the duress wipe (§3) and a full sign-out. */
  async clear(): Promise<void> {
    await this.storage.removeItem(STATE_KEY);
    await this.storage.removeItem(ISSUES_KEY);
    this._state = undefined;
    this._issues = undefined;
  }
}
