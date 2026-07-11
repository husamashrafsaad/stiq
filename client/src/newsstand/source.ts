/**
 * IssueSource — the pluggable seam between the device consumer and wherever issue bytes come from
 * (NEWSSTAND_ARCHITECTURE.md §2). The viewer, store, verification, and UI all render from local
 * storage regardless of the source, so swapping the source never touches anything above it.
 *
 *   • FixtureIssueSource (here) — pure JS, zero transport: signs manifests with generated keypairs
 *     and builds real store-only zips, so the entire pipeline (verify → store → ready-gate →
 *     selection → viewer) runs in jest and on-device with no network.
 *   • TorIssueSource (later, §8) — the real separate (non-community, non-relay) mechanism, dropped
 *     in behind this same interface. NOT built here (issuing/transport is out of scope).
 */
import type {BundleProgress, Issue, Publication} from './types';
import {buildFixtureCorpus, type FixtureCorpus} from './fixtures';
import type {NewsstandStore} from './store';

export interface IssueSource {
  /** Publications this source knows about (subscribable). */
  listPublications(): Promise<Publication[]>;
  /** Verified issue manifests (metadata + procedural cover; no prose) for the given publications. */
  syncManifests(pubs: Publication[]): Promise<Issue[]>;
  /**
   * Fetch an issue's bundle bytes, reporting progress. The caller verifies sha256 and stores the
   * bytes (BundleStore.put) — this only produces the bytes. Rejects on failure.
   */
  fetchBundle(issue: Issue, onProgress?: (p: BundleProgress) => void): Promise<Uint8Array>;
}

export interface FixtureSourceOptions {
  /** Simulated per-issue download duration in ms (progress ticks). 0 = instant. Default 0 (tests). */
  downloadMs?: number;
  /** setTimeout injection for tests; defaults to the global. */
  setTimeoutFn?: (fn: () => void, ms: number) => unknown;
}

/**
 * Fixture source built from a prototype-derived corpus: real signed manifests + real store-only zip
 * bundles, held in memory. Deterministic per instance (keys generated at construction).
 */
export class FixtureIssueSource implements IssueSource {
  private readonly corpus: FixtureCorpus;
  private readonly opts: FixtureSourceOptions;

  constructor(corpus: FixtureCorpus = buildFixtureCorpus(), opts: FixtureSourceOptions = {}) {
    this.corpus = corpus;
    this.opts = opts;
  }

  async listPublications(): Promise<Publication[]> {
    return this.corpus.publications.slice();
  }

  async syncManifests(pubs: Publication[]): Promise<Issue[]> {
    const want = new Set(pubs.map(p => p.pubkey));
    return this.corpus.issues.filter(i => want.has(i.issue.issuer)).map(i => i.issue);
  }

  /** Expose the corpus so callers can prime a store without a second (expensive) build. */
  getCorpus(): FixtureCorpus {
    return this.corpus;
  }

  async fetchBundle(issue: Issue, onProgress?: (p: BundleProgress) => void): Promise<Uint8Array> {
    const entry = this.corpus.issues.find(i => i.issue.id === issue.id);
    if (!entry) {
      throw new Error(`fixture bundle not found for issue ${issue.id}`);
    }
    const bytes = entry.bundle;
    const total = bytes.length;
    const downloadMs = this.opts.downloadMs ?? 0;

    if (downloadMs <= 0 || !onProgress) {
      onProgress?.({state: 'downloading', fraction: 1, received: total});
      return bytes;
    }

    // Simulate a slow background download with a few progress ticks (pillar 1 "preparing" state).
    const ticks = 5;
    const setTimeoutFn = this.opts.setTimeoutFn ?? ((fn, ms) => setTimeout(fn, ms));
    for (let i = 1; i <= ticks; i++) {
      await new Promise<void>(resolve => setTimeoutFn(() => resolve(), downloadMs / ticks));
      onProgress({state: 'downloading', fraction: i / ticks, received: Math.floor((total * i) / ticks)});
    }
    return bytes;
  }
}

/**
 * Populate the newsstand store from a source's manifests, so the community feed's doormat / seal
 * badge reflect pending letters BEFORE the newsstand screen is ever opened (otherwise the feed reads
 * an empty store at boot → pendingCount 0 → the doormat never shows). Also auto-subscribes a fresh
 * reader to every publication (the deniability default). Idempotent. For the fixture build this runs
 * against FixtureIssueSource; a real transport build's background sync would populate the store the
 * same way, making this shim unnecessary.
 */
export async function primeNewsstandStore(store: NewsstandStore, source: IssueSource): Promise<void> {
  const pubs = await source.listPublications();
  for (const p of pubs) {
    await store.upsertPublication(p);
  }
  const issues = await source.syncManifests(pubs);
  for (const i of issues) {
    await store.putIssue(i);
  }
  if (Object.keys(await store.subscriptions()).length === 0) {
    for (const p of pubs) {
      await store.setSubscribed(p.pubkey, true);
    }
  }
}
