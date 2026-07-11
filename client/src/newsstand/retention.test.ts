import {issuesToSweep, retentionSeconds, sweepRetention} from './retention';
import {NewsstandStore} from './store';
import {MemoryBundleStore} from './bundleStore';
import {sha256Hex} from '../util/hash';
import type {SecureStorage} from '../keys/keystore';
import type {Issue} from './types';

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

function issue(id: string, publishedAt: number): Issue {
  return {
    id,
    issuer: 'x',
    publishedAt,
    label: 'L',
    title: `title-${id}`,
    cover: {template: 'plain-letter', params: {}},
    transport: 'onion',
    bundle: {size: 4, sha256: 'a'.repeat(64), entry: 'index.html'},
    sig: 'sig',
  };
}

const DAY = 86400;

describe('issuesToSweep', () => {
  it('sweeps only past the window', () => {
    const readAt = {a: 0, b: 100};
    expect(issuesToSweep(readAt, '1w', 7 * DAY).sort()).toEqual(['a']);
    expect(issuesToSweep(readAt, '1w', 7 * DAY + 100).sort()).toEqual(['a', 'b']);
  });
  it('forever sweeps nothing', () => {
    expect(retentionSeconds('forever')).toBe(Infinity);
    expect(issuesToSweep({a: 0}, 'forever', 10 ** 12)).toEqual([]);
  });
});

describe('sweepRetention', () => {
  it('keeps a tombstone, drops the manifest + bundle, retains the filed flag', async () => {
    const store = new NewsstandStore(memStorage());
    const bundles = new MemoryBundleStore();
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const it = issue('i1', 0);
    it.bundle.sha256 = sha256Hex(bytes); // real sha256 so put succeeds
    await store.putIssue(it);
    await bundles.put('i1', bytes, it.bundle.sha256);
    await store.file('i1', 0);
    await store.setPrefs({retention: '1w'});

    const swept = await sweepRetention(store, bundles, 8 * DAY);
    expect(swept).toEqual(['i1']);
    expect(await bundles.has('i1')).toBe(false);
    expect(await store.issue('i1')).toBeUndefined();
    expect((await store.tombstones()).map(t => t.id)).toEqual(['i1']);
    // still filed → never re-surfaces / re-downloads
    expect(await store.isFiled('i1')).toBe(true);
  });
});
