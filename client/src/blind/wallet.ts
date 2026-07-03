/**
 * Epoch wallet — the member's stash of blind anti-spam tokens.
 *
 * Each blind post spends one token. The organizer blind-signs N tokens per epoch (enforcing the
 * per-member rate cap at issuance); because they are blind-signed the organizer cannot link a
 * token to an npub, so tokens are publish-only and un-revocable. The wallet holds the unspent
 * tokens, spends them FIFO, and knows which epoch it last drew for so the app can top up.
 *
 * Tokens are bearer secrets: persisted ONLY in hardware-backed SecureStorage (never AsyncStorage,
 * never logged). This module is PURE (no React) — storage and the token-mint are injected.
 */
import {bytesToBase64, base64ToBytes} from '../util/base64';
import type {SecureStorage} from '../keys/keystore';

/** A drawn credential ready to spend: the (prepared) token and the issuer's signature over it. */
export interface Token {
  token: Uint8Array;
  sig: Uint8Array;
}

/** Serialized form kept in secure storage (base64 so it survives a string store). */
interface StoredToken {
  t: string; // base64 token
  s: string; // base64 issuer signature
  e: number; // epoch drawn for
}

/** Mints one fresh blind token (blind → issuer sign → unblind). Injected; see ./blindTokenSource. */
export type MintToken = () => Promise<Token>;

const WALLET_ITEM = 'stiq.wallet.tokens';
const EPOCH_ITEM = 'stiq.wallet.epoch';

/**
 * The member's blind-token wallet. Construct once with the app's SecureStorage; an optional
 * namespace isolates wallets across enrolled communities (mirrors KeyStore's per-slot namespace).
 */
export class EpochWallet {
  private readonly walletKey: string;
  private readonly epochKey: string;

  constructor(private readonly storage: SecureStorage, namespace = '') {
    const suffix = namespace ? `.${namespace}` : '';
    this.walletKey = WALLET_ITEM + suffix;
    this.epochKey = EPOCH_ITEM + suffix;
  }

  /** Number of unspent tokens currently held. */
  async count(): Promise<number> {
    return (await this.load()).length;
  }

  /** The epoch the wallet last drew tokens for, or -1 if it has never drawn. */
  async lastEpoch(): Promise<number> {
    try {
      const raw = await this.storage.getItem(this.epochKey);
      if (raw === null) return -1;
      const n = Number(raw);
      return Number.isInteger(n) ? n : -1;
    } catch {
      return -1;
    }
  }

  /**
   * Draw `count` fresh tokens for `epoch` and add them to the wallet. Returns the new total held.
   * Partial success is preserved: if the issuer stops responding after k tokens, those k are kept
   * and the error is rethrown so the caller can retry the remainder.
   */
  async draw(epoch: number, count: number, mint: MintToken): Promise<number> {
    const held = await this.load();
    try {
      for (let i = 0; i < count; i++) {
        const {token, sig} = await mint();
        held.push({t: bytesToBase64(token), s: bytesToBase64(sig), e: epoch});
      }
    } finally {
      await this.save(held);
      await this.storage.setItem(this.epochKey, String(epoch));
    }
    return held.length;
  }

  /**
   * Deposit already-drawn tokens (e.g. from the Tor batch draw, which unblinds a whole batch at
   * once) into the wallet for `epoch`. Returns the new total held.
   */
  async add(epoch: number, tokens: Token[]): Promise<number> {
    const held = await this.load();
    for (const t of tokens) {
      held.push({t: bytesToBase64(t.token), s: bytesToBase64(t.sig), e: epoch});
    }
    await this.save(held);
    await this.storage.setItem(this.epochKey, String(epoch));
    return held.length;
  }

  /**
   * Remove and return one token to spend on a post, or null if the wallet is empty. FIFO so the
   * oldest tokens (which the relay may prune first under epoch rotation) are used up first.
   */
  async spend(): Promise<Token | null> {
    const held = await this.load();
    const next = held.shift();
    if (!next) return null;
    await this.save(held);
    return {token: base64ToBytes(next.t), sig: base64ToBytes(next.s)};
  }

  /**
   * Remove and return `n` tokens (FIFO) for a weight-priced post, or null if the wallet holds fewer
   * than `n` — spending NONE in that case. All-or-nothing mirrors the relay's SpendAll: a
   * weight-priced event must pay its full cost or not at all, so a partial spend can never strand
   * tokens on an event the relay will reject.
   */
  async spendMany(n: number): Promise<Token[] | null> {
    if (n <= 0) return [];
    const held = await this.load();
    if (held.length < n) return null;
    const taken = held.splice(0, n);
    await this.save(held);
    return taken.map(t => ({token: base64ToBytes(t.t), sig: base64ToBytes(t.s)}));
  }

  /** Wipe the wallet (duress reset / re-enroll). */
  async clear(): Promise<void> {
    await this.storage.removeItem(this.walletKey);
    await this.storage.removeItem(this.epochKey);
  }

  private async load(): Promise<StoredToken[]> {
    try {
      const raw = await this.storage.getItem(this.walletKey);
      if (!raw) return [];
      const parsed = JSON.parse(raw) as StoredToken[];
      return Array.isArray(parsed) ? parsed.filter(isStoredToken) : [];
    } catch {
      return [];
    }
  }

  private async save(tokens: StoredToken[]): Promise<void> {
    await this.storage.setItem(this.walletKey, JSON.stringify(tokens));
  }
}

function isStoredToken(v: unknown): v is StoredToken {
  const t = v as StoredToken;
  return !!t && typeof t.t === 'string' && typeof t.s === 'string' && typeof t.e === 'number';
}
