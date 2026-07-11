import {NewsstandCoordinator} from './coordinator';
import {NewsstandStore} from './store';
import {MemoryBundleStore} from './bundleStore';
import {FixtureIssueSource} from './source';
import {buildFixtureCorpus} from './fixtures';
import type {IssueSource} from './source';
import type {SecureStorage} from '../keys/keystore';
import type {BundleProgress, Issue} from './types';

function memStorage(): SecureStorage {
  const m = new Map<string, string>();
  return {
    async getItem(k) {
      return m.get(k) ?? null;
    },
    async setItem(k, v) {
      m.set(k, v);
    },
    async removeItem(k) {
      m.delete(k);
    },
  };
}

/** A source that counts fetches, so we can assert open() never triggers one. */
function countingSource(inner: IssueSource): {src: IssueSource; count: () => number} {
  let n = 0;
  return {
    count: () => n,
    src: {
      listPublications: () => inner.listPublications(),
      syncManifests: pubs => inner.syncManifests(pubs),
      fetchBundle: (issue: Issue, onProgress?: (p: BundleProgress) => void) => {
        n++;
        return inner.fetchBundle(issue, onProgress);
      },
    },
  };
}

describe('NewsstandCoordinator', () => {
  it('open() never fetches; prefetch() makes the stand ready', async () => {
    const corpus = buildFixtureCorpus();
    const {src, count} = countingSource(new FixtureIssueSource(corpus));
    const store = new NewsstandStore(memStorage());
    const bundles = new MemoryBundleStore();
    const coord = new NewsstandCoordinator(src, store, bundles);

    await coord.syncManifests();
    const pubs = await store.publications();
    for (const p of pubs) {await coord.setSubscribed(p.pubkey, true);}

    const now = Math.floor(Date.UTC(2026, 6, 11) / 1000);

    // Before any prefetch, opening a stand issue must NOT fetch — it returns null (preparing).
    const slots = await coord.stand(now);
    expect(slots.length).toBeGreaterThan(0);
    const first = slots[0]!.issue.id;
    expect(await coord.open(first)).toBeNull();
    expect(count()).toBe(0); // open did not fetch

    // Prefetch downloads the stand bundles; now open returns the issue.
    await coord.prefetch(now);
    expect(count()).toBeGreaterThan(0);
    expect(await coord.open(first)).not.toBeNull();
    expect((await coord.progressOf(first)).state).toBe('ready');
  });

  it('onion-only skips a clearnet issue', async () => {
    const corpus = buildFixtureCorpus();
    const store = new NewsstandStore(memStorage());
    const bundles = new MemoryBundleStore();
    const coord = new NewsstandCoordinator(new FixtureIssueSource(corpus), store, bundles);
    await coord.syncManifests();
    for (const p of await store.publications()) {await coord.setSubscribed(p.pubkey, true);}
    await store.setPrefs({onionOnly: true});

    const clearnetIssue = corpus.issues.find(i => i.issue.transport === 'clearnet')!.issue;
    const ok = await coord.ensureDownloaded(clearnetIssue);
    expect(ok).toBe(false);
    expect(await bundles.has(clearnetIssue.id)).toBe(false);
  });

  it('filing frees the slot and removes it from re-selection', async () => {
    const corpus = buildFixtureCorpus();
    const store = new NewsstandStore(memStorage());
    const coord = new NewsstandCoordinator(new FixtureIssueSource(corpus), store, new MemoryBundleStore());
    await coord.syncManifests();
    for (const p of await store.publications()) {await coord.setSubscribed(p.pubkey, true);}

    const now = Math.floor(Date.UTC(2026, 6, 11) / 1000);
    const before = await coord.stand(now);
    const target = before[0]!.issue.id;
    await coord.file(target, now);
    const after = await coord.stand(now);
    expect(after.map(s => s.issue.id)).not.toContain(target);
  });

  it('progressOf reports ready from disk even with an empty progress map (cold-launch; audit M2)', async () => {
    // A fresh coordinator (no in-RAM progress) over a bundle store that already has the bytes must
    // still report ready — the "has-bundle ⇒ ready" contract that the archived-letter fix relies on.
    const corpus = buildFixtureCorpus();
    const bundles = new MemoryBundleStore();
    const entry = corpus.issues[0]!;
    await bundles.put(entry.issue.id, entry.bundle, entry.issue.bundle.sha256);

    const coord = new NewsstandCoordinator(new FixtureIssueSource(corpus), new NewsstandStore(memStorage()), bundles);
    await coord.syncManifests(); // manifests on disk, but NO prefetch/setProgress ran — the RAM map is empty
    expect((await coord.progressOf(entry.issue.id)).state).toBe('ready');
    expect(await coord.open(entry.issue.id)).not.toBeNull(); // and open() succeeds without fetching
  });
});
