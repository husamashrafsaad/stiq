import {EpochWallet, type Token, type MintToken} from './wallet';
import type {SecureStorage} from '../keys/keystore';

class InMemoryStorage implements SecureStorage {
  private m = new Map<string, string>();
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

/** A deterministic mint: token bytes encode a counter so we can assert FIFO ordering. */
function countingMint(): MintToken {
  let n = 0;
  return async (): Promise<Token> => {
    const i = n++;
    return {token: Uint8Array.of(i), sig: Uint8Array.of(255 - i)};
  };
}

describe('EpochWallet', () => {
  it('draws N tokens, reports count + epoch', async () => {
    const w = new EpochWallet(new InMemoryStorage());
    expect(await w.count()).toBe(0);
    expect(await w.lastEpoch()).toBe(-1);

    const total = await w.draw(7, 5, countingMint());
    expect(total).toBe(5);
    expect(await w.count()).toBe(5);
    expect(await w.lastEpoch()).toBe(7);
  });

  it('spends FIFO and depletes', async () => {
    const w = new EpochWallet(new InMemoryStorage());
    await w.draw(1, 3, countingMint());

    const a = await w.spend();
    const b = await w.spend();
    expect(a!.token[0]).toBe(0); // oldest first
    expect(b!.token[0]).toBe(1);
    expect(await w.count()).toBe(1);

    await w.spend();
    expect(await w.count()).toBe(0);
    expect(await w.spend()).toBeNull();
  });

  it('spendMany takes N tokens FIFO, all-or-nothing', async () => {
    const w = new EpochWallet(new InMemoryStorage());
    await w.draw(1, 5, countingMint());

    const three = await w.spendMany(3);
    expect(three).toHaveLength(3);
    expect(three!.map(t => t.token[0])).toEqual([0, 1, 2]); // oldest three, in order
    expect(await w.count()).toBe(2);

    // Asking for more than held spends NONE (all-or-nothing, mirrors the relay's SpendAll).
    expect(await w.spendMany(3)).toBeNull();
    expect(await w.count()).toBe(2); // unchanged

    expect(await w.spendMany(0)).toEqual([]); // zero is a no-op
    expect(await w.count()).toBe(2);
  });

  it('persists across instances (survives app restart)', async () => {
    const storage = new InMemoryStorage();
    await new EpochWallet(storage).draw(2, 4, countingMint());
    const reopened = new EpochWallet(storage);
    expect(await reopened.count()).toBe(4);
    expect(await reopened.lastEpoch()).toBe(2);
  });

  it('keeps partially-drawn tokens if the issuer fails mid-batch', async () => {
    const w = new EpochWallet(new InMemoryStorage());
    let n = 0;
    const flakyMint: MintToken = async () => {
      if (n === 2) throw new Error('issuer offline');
      const i = n++;
      return {token: Uint8Array.of(i), sig: Uint8Array.of(i)};
    };
    await expect(w.draw(9, 5, flakyMint)).rejects.toThrow('issuer offline');
    expect(await w.count()).toBe(2); // the two that succeeded are kept
  });

  it('isolates wallets by namespace', async () => {
    const storage = new InMemoryStorage();
    const a = new EpochWallet(storage, 'communityA');
    const b = new EpochWallet(storage, 'communityB');
    await a.draw(1, 3, countingMint());
    expect(await a.count()).toBe(3);
    expect(await b.count()).toBe(0);
  });

  it('deposits a pre-drawn batch (the Tor draw path) and spends it', async () => {
    const w = new EpochWallet(new InMemoryStorage());
    const batch: Token[] = [
      {token: Uint8Array.of(10), sig: Uint8Array.of(20)},
      {token: Uint8Array.of(11), sig: Uint8Array.of(21)},
    ];
    const total = await w.add(5, batch);
    expect(total).toBe(2);
    expect(await w.lastEpoch()).toBe(5);
    const first = await w.spend();
    expect(first!.token[0]).toBe(10);
    expect(await w.count()).toBe(1);
  });

  it('clears on reset', async () => {
    const w = new EpochWallet(new InMemoryStorage());
    await w.draw(1, 3, countingMint());
    await w.clear();
    expect(await w.count()).toBe(0);
    expect(await w.lastEpoch()).toBe(-1);
  });
});
