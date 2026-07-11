import {NewsstandStore} from './store';
import type {SecureStorage} from '../keys/keystore';

function memStorage(): {storage: SecureStorage; map: Map<string, string>} {
  const map = new Map<string, string>();
  const storage: SecureStorage = {
    async getItem(k) {
      return map.get(k) ?? null;
    },
    async setItem(k, v) {
      map.set(k, v);
    },
    async removeItem(k) {
      map.delete(k);
    },
  };
  return {storage, map};
}

describe('NewsstandStore', () => {
  it('defaults: empty subs, default prefs, not reader-only', async () => {
    const {storage} = memStorage();
    const s = new NewsstandStore(storage);
    expect(await s.subscriptions()).toEqual({});
    expect((await s.prefs()).retention).toBe('1m');
    expect(await s.readerOnly()).toBe(false);
  });

  it('subscribe + pace persist and survive a fresh instance', async () => {
    const {storage} = memStorage();
    const s = new NewsstandStore(storage);
    await s.setSubscribed('pub1', true);
    await s.setPace('pub1', 'monthly');
    const s2 = new NewsstandStore(storage);
    const subs = await s2.subscriptions();
    expect(subs.pub1).toEqual({subscribed: true, pace: 'monthly'});
  });

  it('filing is one-way and idempotent (earliest time wins)', async () => {
    const {storage} = memStorage();
    const s = new NewsstandStore(storage);
    await s.file('i1', 100);
    await s.file('i1', 200);
    expect(await s.isFiled('i1')).toBe(true);
    expect((await s.readAt()).i1).toBe(100);
    expect([...(await s.readSet())]).toEqual(['i1']);
  });

  it('setPrefs merges partially', async () => {
    const {storage} = memStorage();
    const s = new NewsstandStore(storage);
    await s.setPrefs({nsMode: true});
    const p = await s.prefs();
    expect(p.nsMode).toBe(true);
    expect(p.autodl).toBe(true); // untouched default
  });

  it('clear wipes all state (duress)', async () => {
    const {storage, map} = memStorage();
    const s = new NewsstandStore(storage);
    await s.setSubscribed('pub1', true);
    await s.file('i1', 1);
    await s.setReaderOnly(true);
    await s.clear();
    expect(map.size).toBe(0);
    const s2 = new NewsstandStore(storage);
    expect(await s2.subscriptions()).toEqual({});
    expect(await s2.isFiled('i1')).toBe(false);
    expect(await s2.readerOnly()).toBe(false);
  });
});
