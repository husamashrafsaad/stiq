/**
 * ReadWallet (C7 content-encryption read meter) — proves the read-token wallet behaves EXACTLY like
 * the posting-token EpochWallet (draw/spend/persist FIFO, per-slot siloing, issuer-key self-heal) but
 * lives under a DISTINCT storage base so the two token budgets never collide. Mirrors wallet.test.ts.
 */
import {EpochWallet, walletKeyFingerprint, type Token, type MintToken} from './wallet';
import {ReadWallet, readWalletStorageKeys, READ_WALLET_ITEMS} from './readWallet';
import type {SecureStorage} from '../keys/keystore';

class InMemoryStorage implements SecureStorage {
  m = new Map<string, string>();
  async setItem(k: string, v: string): Promise<void> {
    this.m.set(k, v);
  }
  async getItem(k: string): Promise<string | null> {
    return this.m.has(k) ? this.m.get(k)! : null;
  }
  async removeItem(k: string): Promise<void> {
    this.m.delete(k);
  }
}

function countingMint(): MintToken {
  let n = 0;
  return async (): Promise<Token> => {
    const i = n++;
    return {token: Uint8Array.of(i), sig: Uint8Array.of(255 - i), secret: Uint8Array.of(i, 1)};
  };
}

describe('ReadWallet', () => {
  it('draws, spends FIFO, and reports count + epoch like the posting wallet', async () => {
    const w = new ReadWallet(new InMemoryStorage());
    expect(await w.count()).toBe(0);
    expect(await w.lastEpoch()).toBe(-1);

    await w.draw(4, 3, countingMint());
    expect(await w.count()).toBe(3);
    expect(await w.lastEpoch()).toBe(4);

    const a = await w.spend();
    const b = await w.spend();
    expect(a!.token[0]).toBe(0); // oldest first
    expect(b!.token[0]).toBe(1);
    expect(await w.count()).toBe(1);
  });

  it('deposits a pre-drawn batch (the Tor read draw) and spends it', async () => {
    const w = new ReadWallet(new InMemoryStorage());
    const batch: Token[] = [
      {token: Uint8Array.of(10), sig: Uint8Array.of(20), secret: Uint8Array.of(30)},
      {token: Uint8Array.of(11), sig: Uint8Array.of(21), secret: Uint8Array.of(31)},
    ];
    expect(await w.add(5, batch)).toBe(2);
    expect((await w.spend())!.token[0]).toBe(10);
    expect(await w.count()).toBe(1);
  });

  it('persists across instances (survives app restart)', async () => {
    const storage = new InMemoryStorage();
    await new ReadWallet(storage).draw(2, 4, countingMint());
    const reopened = new ReadWallet(storage);
    expect(await reopened.count()).toBe(4);
    expect(await reopened.lastEpoch()).toBe(2);
  });

  it('siloes read tokens by namespace (per-account read budget)', async () => {
    const storage = new InMemoryStorage();
    const a = new ReadWallet(storage, 'accountA');
    const b = new ReadWallet(storage, 'accountB');
    await a.draw(1, 3, countingMint());
    expect(await a.count()).toBe(3);
    expect(await b.count()).toBe(0); // B's namespace untouched
  });

  it('self-heals on a K_read issuer-key rotation / domain-sep cutover (discards the stale batch)', async () => {
    const storage = new InMemoryStorage();
    const FP_OLD = walletKeyFingerprint('K_read_old');
    const FP_NEW = walletKeyFingerprint('K_read_new');

    await new ReadWallet(storage, 'c', FP_OLD).draw(1, 3, countingMint());
    expect(await new ReadWallet(storage, 'c', FP_OLD).count()).toBe(3);

    // A wallet bound to the rotated read key sees the old batch as unspendable → discards it, then
    // the next draw refills under the new key with no re-enroll.
    const rotated = new ReadWallet(storage, 'c', FP_NEW);
    expect(await rotated.count()).toBe(0);
    await rotated.draw(2, 2, countingMint());
    expect(await new ReadWallet(storage, 'c', FP_NEW).count()).toBe(2);
  });

  it('does NOT collide with the posting-token wallet in the same store (separate budgets)', async () => {
    const storage = new InMemoryStorage();
    const post = new EpochWallet(storage, 'slot');
    const read = new ReadWallet(storage, 'slot');
    await post.draw(1, 5, countingMint());
    await read.draw(1, 2, countingMint());
    // Each wallet reports ONLY its own tokens — the two pools are independent.
    expect(await post.count()).toBe(5);
    expect(await read.count()).toBe(2);

    // And they persist under different storage keys (no shared item name).
    const rw = readWalletStorageKeys('slot');
    expect(rw.tokens).toBe(`${READ_WALLET_ITEMS.tokens}.slot`);
    expect(rw.tokens).not.toContain('stiq.wallet.tokens');
    expect(await storage.getItem(rw.tokens)).not.toBeNull(); // read tokens persisted here
    expect(await storage.getItem('stiq.wallet.tokens.slot')).not.toBeNull(); // post tokens elsewhere
  });
});
