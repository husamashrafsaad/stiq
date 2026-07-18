/**
 * Media token wallets (asks #3/#4) — proves the four per-media budgets (picture/audio × write/read)
 * each behave like the posting EpochWallet but live under DISTINCT storage bases so none collide with
 * each other, with the posting pool, or with the content-read pool. Mirrors readWallet.test.ts.
 */
import {EpochWallet, type Token, type MintToken} from './wallet';
import {ReadWallet} from './readWallet';
import {
  makeMediaWallets,
  mediaWalletStorageKeys,
  MEDIA_PURPOSES,
  MEDIA_WALLET_ITEMS,
  type MediaPurpose,
} from './mediaWallets';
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

describe('media wallets', () => {
  it('constructs one EpochWallet per media purpose', () => {
    const wallets = makeMediaWallets(new InMemoryStorage(), 'slot');
    expect([...wallets.keys()].sort()).toEqual([...MEDIA_PURPOSES].sort());
    for (const purpose of MEDIA_PURPOSES) {
      expect(wallets.get(purpose)).toBeInstanceOf(EpochWallet);
    }
  });

  it('keeps each of the four budgets independent (no cross-domain bleed)', async () => {
    const wallets = makeMediaWallets(new InMemoryStorage(), 'slot');
    const draw: Record<MediaPurpose, number> = {
      'picture-write': 5,
      'picture-read': 3,
      'audio-write': 2,
      'audio-read': 1,
    };
    for (const purpose of MEDIA_PURPOSES) {
      await wallets.get(purpose)!.draw(1, draw[purpose], countingMint());
    }
    for (const purpose of MEDIA_PURPOSES) {
      expect(await wallets.get(purpose)!.count()).toBe(draw[purpose]);
    }
  });

  it('does NOT collide with the posting or content-read pools in the same store', async () => {
    const storage = new InMemoryStorage();
    const post = new EpochWallet(storage, 'slot');
    const read = new ReadWallet(storage, 'slot');
    const media = makeMediaWallets(storage, 'slot');
    await post.draw(1, 7, countingMint());
    await read.draw(1, 4, countingMint());
    await media.get('picture-write')!.draw(1, 2, countingMint());
    expect(await post.count()).toBe(7);
    expect(await read.count()).toBe(4);
    expect(await media.get('picture-write')!.count()).toBe(2);
    // Every other media pool stays empty — only picture-write was drawn.
    for (const purpose of MEDIA_PURPOSES) {
      if (purpose !== 'picture-write') expect(await media.get(purpose)!.count()).toBe(0);
    }
  });

  it('persists each pool under a distinct storage base, siloed by namespace', async () => {
    const storage = new InMemoryStorage();
    const media = makeMediaWallets(storage, 'slot');
    await media.get('audio-read')!.draw(1, 1, countingMint());
    // audio-read tokens land under their own base+namespace key, nothing else.
    const audReadKey = `${MEDIA_WALLET_ITEMS['audio-read'].tokens}.slot`;
    expect(await storage.getItem(audReadKey)).not.toBeNull();
    expect(await storage.getItem(`${MEDIA_WALLET_ITEMS['picture-write'].tokens}.slot`)).toBeNull();
    // The exported wipe keys cover all four pools' three items each (12 keys), all namespaced.
    const keys = mediaWalletStorageKeys('slot');
    expect(keys).toHaveLength(4);
    for (const k of keys) {
      expect(k.tokens.endsWith('.slot')).toBe(true);
      expect(k.epoch.endsWith('.slot')).toBe(true);
      expect(k.keyfp.endsWith('.slot')).toBe(true);
    }
  });

  it('siloes media tokens by namespace (per-account media budget)', async () => {
    const storage = new InMemoryStorage();
    const a = makeMediaWallets(storage, 'accountA');
    const b = makeMediaWallets(storage, 'accountB');
    await a.get('picture-write')!.draw(1, 3, countingMint());
    expect(await a.get('picture-write')!.count()).toBe(3);
    expect(await b.get('picture-write')!.count()).toBe(0);
  });
});
