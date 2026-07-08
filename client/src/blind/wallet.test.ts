import {EpochWallet, walletKeyFingerprint, type Token, type MintToken} from './wallet';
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

describe('EpochWallet — posting-key fingerprint siloing (self-heal on issuer-key rotation)', () => {
  const FP_ENROLL = walletKeyFingerprint('K_enroll'); // pre-domain-separation / single-key deployment
  const FP_POST = walletKeyFingerprint('K_post'); // after a domain-sep cutover / key rotation

  it('(a) discards stale tokens when the issuer key changes, and the next top-up redraws under the new key', async () => {
    const storage = new InMemoryStorage();
    // Draw a batch under the OLD posting key.
    await new EpochWallet(storage, 'c', FP_ENROLL).draw(1, 3, countingMint());
    expect(await new EpochWallet(storage, 'c', FP_ENROLL).count()).toBe(3);

    // Domain-sep cutover: the community's posting key is now K_post. A wallet bound to the new
    // fingerprint (SAME cid namespace, i.e. the same re-enrolled community) sees the old batch as
    // unspendable and discards it on load — no re-enroll, no user action.
    const rotated = new EpochWallet(storage, 'c', FP_POST);
    expect(await rotated.count()).toBe(0);

    // The normal top-up now draws a fresh batch under the new key; it is stamped and kept.
    await rotated.draw(2, 4, countingMint());
    expect(await new EpochWallet(storage, 'c', FP_POST).count()).toBe(4);
    expect(await new EpochWallet(storage, 'c', FP_POST).lastEpoch()).toBe(2);
  });

  it('(b) keeps tokens when the posting key is unchanged', async () => {
    const storage = new InMemoryStorage();
    await new EpochWallet(storage, 'c', FP_POST).draw(1, 3, countingMint());
    // Reopen under the SAME fingerprint (app restart, same community/key) → tokens survive.
    const reopened = new EpochWallet(storage, 'c', FP_POST);
    expect(await reopened.count()).toBe(3);
    expect(await reopened.lastEpoch()).toBe(1);
    // A subsequent spend still works (proves the tokens weren't quietly discarded).
    expect((await reopened.spend())!.token[0]).toBe(0);
  });

  it('(c) discards a legacy wallet that holds tokens but carries NO fingerprint stamp, on first load', async () => {
    const storage = new InMemoryStorage();
    // Simulate a batch written by a build that predates this mechanism: tokens, but no stamp.
    await new EpochWallet(storage, 'c').draw(1, 5, countingMint());
    expect(await new EpochWallet(storage, 'c').count()).toBe(5); // still visible to an UNBOUND wallet

    // The first fingerprint-bound load treats the unknown-provenance batch as stale → discards it.
    const healed = new EpochWallet(storage, 'c', FP_POST);
    expect(await healed.count()).toBe(0);
    // And the discard is durable: reopening under the same key keeps it empty until a fresh draw.
    expect(await new EpochWallet(storage, 'c', FP_POST).count()).toBe(0);
  });

  it('(e) siloes per namespace even under the SAME issuer fingerprint (no cross-cid bleed)', async () => {
    const storage = new InMemoryStorage();
    const a = new EpochWallet(storage, 'A', FP_POST);
    const b = new EpochWallet(storage, 'B', FP_POST);
    await a.draw(1, 3, countingMint());
    expect(await a.count()).toBe(3);
    expect(await b.count()).toBe(0); // B's namespace is untouched by A's draw
  });

  it('binding the fingerprint later (setKeyFingerprint) also triggers the stale-token discard', async () => {
    const storage = new InMemoryStorage();
    await new EpochWallet(storage, 'c', FP_ENROLL).draw(1, 3, countingMint());
    const w = new EpochWallet(storage, 'c'); // constructed unbound (mirrors rebuildIdentity)
    expect(await w.count()).toBe(3); // unbound → sees the old tokens
    w.setKeyFingerprint(FP_POST); // runtime binds the current key after resolving the community
    expect(await w.count()).toBe(0); // now reconciled → discarded
  });

  it('clear() wipes the fingerprint stamp so a same-key wallet starts clean afterwards', async () => {
    const storage = new InMemoryStorage();
    const w = new EpochWallet(storage, 'c', FP_POST);
    await w.draw(1, 3, countingMint());
    await w.clear();
    // No stamp remains: a freshly drawn batch under the same key is accepted cleanly.
    await w.draw(2, 2, countingMint());
    expect(await new EpochWallet(storage, 'c', FP_POST).count()).toBe(2);
  });
});
