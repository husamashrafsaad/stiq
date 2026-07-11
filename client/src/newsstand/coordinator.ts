/**
 * NewsstandCoordinator (NEWSSTAND_ARCHITECTURE.md §5, §7.3).
 *
 * Ties the pluggable IssueSource to the local store, the bundle store, and transient download
 * progress. It is where the two load-bearing consumer disciplines live:
 *
 *   • READY-GATE: an issue is openable only once its bundle is downloaded + verified. `open()`
 *     NEVER fetches — it returns null when not ready. Bundles become ready only via `prefetch()`,
 *     the batched background pass.
 *   • NO-FETCH-ON-OPEN: prefetch always covers the ≤5 stand-slot issues (so hold-to-open works);
 *     `autodl` only widens prefetch beyond the stand. Nothing fetches in response to a user gesture,
 *     so opening leaks no read-receipt timing (§7.3/§7.4). `onionOnly` skips clearnet issues.
 *
 * Progress is transient (RAM only) — never persisted; a fresh launch re-derives it from what's on
 * disk (has-bundle ⇒ ready).
 */
import type {BundleStore} from './bundleStore';
import type {IssueSource} from './source';
import type {NewsstandStore} from './store';
import {sweepRetention} from './retention';
import {selectStand, type StandSlot} from './standSelection';
import type {BundleProgress, Issue, Pace} from './types';

export class NewsstandCoordinator {
  private readonly progress = new Map<string, BundleProgress>();
  private listeners = new Set<() => void>();

  constructor(
    private readonly source: IssueSource,
    private readonly store: NewsstandStore,
    private readonly bundles: BundleStore,
  ) {}

  /** Subscribe to progress/state changes (returns an unsubscribe). */
  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    for (const fn of this.listeners) {fn();}
  }

  private setProgress(id: string, p: BundleProgress): void {
    this.progress.set(id, p);
    this.emit();
  }

  /** Sync verified manifests for every known publication into the store. */
  async syncManifests(): Promise<void> {
    const pubs = await this.source.listPublications();
    for (const p of pubs) {
      await this.store.upsertPublication(p);
    }
    const issues = await this.source.syncManifests(pubs);
    for (const issue of issues) {
      await this.store.putIssue(issue);
    }
    this.emit();
  }

  /** Current stand (newest-first, ≤5), computed purely from local state. */
  async stand(now: number): Promise<StandSlot[]> {
    const [publications, subscriptions, issues, read, prefs] = await Promise.all([
      this.store.publications(),
      this.store.subscriptions(),
      this.store.issues(),
      this.store.readSet(),
      this.store.prefs(),
    ]);
    // Under onion-only, a clearnet issue is not selectable — otherwise it holds a stand slot it can
    // never prepare, displacing openable onion issues (audit S1).
    return selectStand({
      publications,
      subscriptions,
      issues,
      read,
      now,
      selectable: i => this.canFetch(i, prefs.onionOnly),
    });
  }

  /** Transient download/verify state of an issue's bundle (disk-aware: has-bundle ⇒ ready). */
  async progressOf(id: string): Promise<BundleProgress> {
    if (await this.bundles.has(id)) {
      return {state: 'ready', fraction: 1};
    }
    return this.progress.get(id) ?? {state: 'absent'};
  }

  private canFetch(issue: Issue, onionOnly: boolean): boolean {
    if (!onionOnly) {return true;}
    return issue.transport === 'onion' || issue.transport === 'both';
  }

  /**
   * Download + verify + store a single issue's bundle (idempotent). This is the ONLY path that
   * produces bytes; it is called from the batched `prefetch`, never from `open`.
   */
  async ensureDownloaded(issue: Issue): Promise<boolean> {
    if (await this.bundles.has(issue.id)) {
      this.setProgress(issue.id, {state: 'ready', fraction: 1});
      return true;
    }
    const prefs = await this.store.prefs();
    if (!this.canFetch(issue, prefs.onionOnly)) {
      this.setProgress(issue.id, {state: 'absent'}); // stale rather than clearnet (onion-only rule)
      return false;
    }
    // Ingest cap (byte-frugality §5): refuse an oversized bundle before fetching its body.
    if (issue.bundle.size > BUNDLE_MAX_BYTES) {
      this.setProgress(issue.id, {state: 'error', error: 'bundle exceeds size cap'});
      return false;
    }
    try {
      this.setProgress(issue.id, {state: 'downloading', fraction: 0});
      const bytes = await this.source.fetchBundle(issue, p => this.setProgress(issue.id, p));
      this.setProgress(issue.id, {state: 'verifying'});
      const ok = await this.bundles.put(issue.id, bytes, issue.bundle.sha256);
      if (!ok) {
        this.setProgress(issue.id, {state: 'error', error: 'integrity check failed'});
        return false;
      }
      this.setProgress(issue.id, {state: 'ready', fraction: 1});
      return true;
    } catch (e) {
      this.setProgress(issue.id, {state: 'error', error: String(e)});
      return false;
    }
  }

  /**
   * Batched background prefetch (§7.3). Always covers the current stand slots so hold-to-open works;
   * when `autodl` is on it additionally prefetches other unfiled issues. Never triggered by a gesture.
   */
  async prefetch(now: number): Promise<void> {
    const slots = await this.stand(now);
    const targets = new Map<string, Issue>();
    for (const s of slots) {targets.set(s.issue.id, s.issue);}

    const prefs = await this.store.prefs();
    if (prefs.autodl) {
      const [issues, read, subs] = await Promise.all([
        this.store.issues(),
        this.store.readSet(),
        this.store.subscriptions(),
      ]);
      for (const issue of issues) {
        if (!read.has(issue.id) && subs[issue.issuer]?.subscribed) {
          targets.set(issue.id, issue);
        }
      }
    }
    for (const issue of targets.values()) {
      await this.ensureDownloaded(issue);
    }
  }

  /**
   * OPEN — returns the issue ONLY if its bundle is ready; NEVER fetches (§7.3). A caller that gets
   * null shows the "preparing" state and waits for the next prefetch. This is the read-receipt guard.
   */
  async open(id: string): Promise<Issue | null> {
    if (!(await this.bundles.has(id))) {
      return null;
    }
    return (await this.store.issue(id)) ?? null;
  }

  /** File an issue away (the only state transition). Frees the slot; keeps it out of re-selection. */
  async file(id: string, now: number): Promise<void> {
    await this.store.file(id, now);
    this.emit();
  }

  async setSubscribed(pubkey: string, subscribed: boolean): Promise<void> {
    await this.store.setSubscribed(pubkey, subscribed);
    this.emit();
  }

  async setPace(pubkey: string, pace: Pace): Promise<void> {
    await this.store.setPace(pubkey, pace);
    this.emit();
  }

  /** Init: sync manifests, sweep expired bundles, then prefetch the stand. */
  async init(now: number): Promise<void> {
    await this.syncManifests();
    await sweepRetention(this.store, this.bundles, now);
    await this.prefetch(now);
  }
}

/** Bundle ingest cap (bytes) — the byte-frugality ceiling for a single Tor circuit (§5). */
export const BUNDLE_MAX_BYTES = 8 * 1024 * 1024;
