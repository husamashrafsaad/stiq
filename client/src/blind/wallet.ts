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
import {sha256Hex} from '../util/hash';
import {utf8ToBytes} from '@noble/hashes/utils.js';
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
const KEYFP_ITEM = 'stiq.wallet.keyfp';

/**
 * Short, stable fingerprint of the posting-token ISSUER KEY a wallet drew under: a 64-bit
 * (16 hex char) sha256 prefix of the issuer public key. Every held token is blind-signed by exactly
 * one issuer key — K_post (`postIssuerPublicKey`), or K_enroll (`issuerPublicKey`) before token
 * domain separation — and the relay rejects a token signed by any OTHER key. The wallet records this
 * fingerprint next to its tokens so it can detect an issuer-key rotation / domain-sep cutover (or any
 * re-enrollment) and discard the now-unspendable batch rather than spend it FIFO into relay
 * rejections. Computed identically to how drawExchange picks the blinding key:
 * `postIssuerPublicKey ?? issuerPublicKey`.
 */
export function walletKeyFingerprint(issuerPublicKey: string): string {
  return sha256Hex(utf8ToBytes(issuerPublicKey)).slice(0, 16);
}

/**
 * The three SecureStorage keys an {@link EpochWallet} uses under a given namespace (its tokens, the
 * last-drawn epoch, and the issuer-key fingerprint stamp). Exposed so the one-time per-slot migration
 * can copy a wallet from its former per-community namespace into the account's per-slot namespace
 * without instantiating a wallet or moving token secrets through app code. Must stay byte-identical to
 * the constructor's key derivation below.
 */
export function walletStorageKeys(namespace: string): {tokens: string; epoch: string; keyfp: string} {
  const suffix = namespace ? `.${namespace}` : '';
  return {tokens: WALLET_ITEM + suffix, epoch: EPOCH_ITEM + suffix, keyfp: KEYFP_ITEM + suffix};
}

/**
 * The member's blind-token wallet. Construct once with the app's SecureStorage; an optional
 * namespace isolates wallets across enrolled communities (mirrors KeyStore's per-slot namespace).
 *
 * The wallet is also SILOED TO ONE ISSUER KEY: pass the current community's posting-key
 * `keyFingerprint` (or bind it later via {@link setKeyFingerprint}) and the wallet self-heals across
 * issuer-key rotations. Held tokens are stamped with the fingerprint of the key they were drawn
 * under; when the current fingerprint differs — a domain-sep cutover, an operator key rotation, or a
 * legacy wallet that carries NO stamp (unknown provenance) — the stale tokens are discarded on the
 * next load so the normal top-up redraws a fresh, spendable batch under the current key. Unspent
 * tokens are cheap to reissue, so discarding on mismatch is safe. With no fingerprint bound
 * (the transient un-enrolled wallet / storage-only tests) reconciliation is disabled and the wallet
 * behaves as a plain token store.
 */
export class EpochWallet {
  private readonly walletKey: string;
  private readonly epochKey: string;
  private readonly fpKey: string;
  private keyFp: string | undefined;

  constructor(private readonly storage: SecureStorage, namespace = '', keyFingerprint?: string) {
    const suffix = namespace ? `.${namespace}` : '';
    this.walletKey = WALLET_ITEM + suffix;
    this.epochKey = EPOCH_ITEM + suffix;
    this.fpKey = KEYFP_ITEM + suffix;
    this.keyFp = keyFingerprint;
  }

  /**
   * Bind (or update) the posting-token issuer-key fingerprint this wallet's tokens must match. The
   * runtime calls this once the active community's posting key is resolved (see AppRuntime), so a
   * later issuer-key rotation / domain-sep cutover is caught on the next load and the stale batch is
   * discarded. Passing `undefined` disables reconciliation (the transient un-enrolled wallet).
   */
  setKeyFingerprint(keyFingerprint: string | undefined): void {
    this.keyFp = keyFingerprint;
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
    await this.storage.removeItem(this.fpKey);
  }

  private async load(): Promise<StoredToken[]> {
    let tokens: StoredToken[];
    try {
      const raw = await this.storage.getItem(this.walletKey);
      const parsed = raw ? (JSON.parse(raw) as StoredToken[]) : [];
      tokens = Array.isArray(parsed) ? parsed.filter(isStoredToken) : [];
    } catch {
      tokens = [];
    }
    return this.reconcileKey(tokens);
  }

  /**
   * Discard tokens that were drawn under a DIFFERENT posting issuer key than the one now bound.
   *
   * This is the wallet's self-heal on an issuer-key rotation / domain-sep cutover: the held tokens
   * are blind-signed by a specific key, so once the community's posting key changes they are dead
   * weight the relay will reject ("invalid blind-post token"). Left in place they would be spent FIFO
   * into silent rejections AND — because the wallet still looks non-empty — suppress both the
   * low-watermark top-up and the on-exhaustion redraw, permanently bricking posting. Dropping them
   * makes the wallet read empty so the normal draw refills under the current key with no re-enroll.
   *
   * A wallet holding tokens but carrying NO stamp (a batch drawn by a build that predates this
   * mechanism — unknown provenance) is treated as stale too: it is discarded on first load rather
   * than trusted. No-op when no fingerprint is bound (reconciliation disabled).
   */
  private async reconcileKey(tokens: StoredToken[]): Promise<StoredToken[]> {
    const current = this.keyFp;
    if (!current) return tokens; // no key context bound → reconciliation disabled
    let stored: string | null;
    try {
      stored = await this.storage.getItem(this.fpKey);
    } catch {
      stored = null;
    }
    if (stored === current) return tokens; // held tokens are under the current key → keep
    // Rotated/unknown key: the held tokens can't be spent under the current key. Drop them (only the
    // tokens+epoch; keep going below to adopt the current-key stamp) so the top-up redraws afresh.
    if (tokens.length > 0) {
      await this.storage.removeItem(this.walletKey);
      await this.storage.removeItem(this.epochKey);
    }
    await this.storage.setItem(this.fpKey, current); // stamp so the fresh batch is recognised as ours
    return [];
  }

  private async save(tokens: StoredToken[]): Promise<void> {
    await this.storage.setItem(this.walletKey, JSON.stringify(tokens));
  }
}

function isStoredToken(v: unknown): v is StoredToken {
  const t = v as StoredToken;
  return !!t && typeof t.t === 'string' && typeof t.s === 'string' && typeof t.e === 'number';
}
