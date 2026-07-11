import {buildFixtureCorpus} from './fixtures';
import {FixtureIssueSource} from './source';
import {verifyBundleBytes} from './verify';
import {MemoryBundleStore} from './bundleStore';

describe('fixture corpus', () => {
  const corpus = buildFixtureCorpus();

  it('every fixture issue verifies and its bundle matches the manifest sha256', () => {
    expect(corpus.publications.length).toBe(7); // 6 publications + STIQ Diagnostics (egress canary)
    expect(corpus.issues.length).toBeGreaterThanOrEqual(7);
    for (const {issue, bundle} of corpus.issues) {
      expect(issue.bundle.size).toBe(bundle.length);
      expect(verifyBundleBytes(bundle, issue.bundle.sha256)).toBe(true);
      // procedural cover is a known template, no markup
      expect(['starfield', 'mast-photo', 'numbers-station', 'almanac', 'tape', 'plain-letter']).toContain(
        issue.cover.template,
      );
    }
  });

  it('bundles are real zips (PK local-file-header magic)', () => {
    for (const {bundle} of corpus.issues) {
      expect(bundle[0]).toBe(0x50); // 'P'
      expect(bundle[1]).toBe(0x4b); // 'K'
      expect(bundle[2]).toBe(0x03);
      expect(bundle[3]).toBe(0x04);
    }
  });
});

describe('FixtureIssueSource', () => {
  it('lists publications and syncs manifests for them', async () => {
    const src = new FixtureIssueSource();
    const pubs = await src.listPublications();
    const issues = await src.syncManifests(pubs);
    expect(issues.length).toBeGreaterThan(0);
  });

  it('fetchBundle returns bytes that verify + store', async () => {
    const src = new FixtureIssueSource();
    const pubs = await src.listPublications();
    const issues = await src.syncManifests(pubs);
    const store = new MemoryBundleStore();
    const issue = issues[0]!;
    const bytes = await src.fetchBundle(issue);
    expect(verifyBundleBytes(bytes, issue.bundle.sha256)).toBe(true);
    expect(await store.put(issue.id, bytes, issue.bundle.sha256)).toBe(true);
    expect(await store.has(issue.id)).toBe(true);
  });

  it('rejects mismatched bytes at the store boundary', async () => {
    const store = new MemoryBundleStore();
    const ok = await store.put('x', new Uint8Array([9, 9, 9]), 'a'.repeat(64));
    expect(ok).toBe(false);
    expect(await store.has('x')).toBe(false);
  });
});
