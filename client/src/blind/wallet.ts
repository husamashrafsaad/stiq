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
 *
 * **Concurrency (bearer-value correctness).** Token value is real: a lost update either resurrects
 * a spent token (the relay later rejects a double-spend) or drops a drawn one. wallet.add() fires on
 * every relay connect (plus a ~30s retry loop) while spendMany() fires on every post/reaction, so
 * these methods overlap constantly. A naive load→mutate→save races: two overlapping reads see the
 * same snapshot and the second save clobbers the first. So the wallet keeps the held tokens in
 * memory as the single source of truth — hydrated from storage exactly once (lazy, single-flight) —
 * mutates that in-memory state SYNCHRONOUSLY (no await between read and write of `held`, so no two
 * mutations can interleave), and persists a snapshot after each change through a serialized write
 * chain so the on-disk order matches the mutation order. The persisted format is unchanged, so
 * wallets written by the old code load without migration.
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

  // In-memory source of truth. `held` is the ordered (FIFO) list of unspent tokens; `epoch` is the
  // last epoch we drew for (-1 = never). Both are hydrated from storage exactly once, then every
  // mutation happens here first and is persisted as a snapshot afterwards.
  private held: StoredToken[] = [];
  private epoch = -1;

  // Single-flight hydration: `hydrated` flips true once the first load completes; `hydrating` holds
  // the in-flight load so concurrent first callers share one storage read instead of racing.
  private hydrated = false;
  private hydrating: Promise<void> | null = null;

  // Serialized persistence: every write is chained onto the previous one so snapshots reach storage
  // in mutation order and can never interleave. A failed write does not wedge the chain.
  private writeChain: Promise<void> = Promise.resolve();

  constructor(private readonly storage: SecureStorage, namespace = '') {
    const suffix = namespace ? `.${namespace}` : '';
    this.walletKey = WALLET_ITEM + suffix;
    this.epochKey = EPOCH_ITEM + suffix;
  }

  /**
   * Number of unspent tokens currently held. Reconciles the in-memory list with storage first: this
   * is a UI/status read (never a hot path — only walletBalance() calls it), and tokens can land in
   * the shared store through a SIBLING EpochWallet instance (the on-demand draw tops up the active
   * community's wallet through its own instance), so an in-memory-only count would under-report a
   * fresh deposit. Reconciling restores the pre-refactor read-through balance without touching the
   * in-memory write hot path (add/spend stay purely in memory).
   */
  async count(): Promise<number> {
    await this.hydrate();
    await this.resyncFromStorage();
    return this.held.length;
  }

  /** The epoch the wallet last drew tokens for, or -1 if it has never drawn. */
  async lastEpoch(): Promise<number> {
    await this.hydrate();
    return this.epoch;
  }

  /**
   * Draw `count` fresh tokens for `epoch` and add them to the wallet. Returns the new total held.
   * Partial success is preserved: if the issuer stops responding after k tokens, those k are kept
   * and the error is rethrown so the caller can retry the remainder.
   */
  async draw(epoch: number, count: number, mint: MintToken): Promise<number> {
    await this.hydrate();
    try {
      for (let i = 0; i < count; i++) {
        const {token, sig} = await mint();
        // Push straight onto the shared in-memory list. mint() awaits, so a concurrent spend may run
        // between iterations; because both operate on `this.held` the draw simply sees the smaller
        // list on the next push — no snapshot to go stale.
        this.held.push({t: bytesToBase64(token), s: bytesToBase64(sig), e: epoch});
      }
    } finally {
      // Persist whatever was minted (even on a mid-batch failure) plus the epoch marker.
      this.epoch = epoch;
      await this.persist(true);
    }
    return this.held.length;
  }

  /**
   * Deposit already-drawn tokens (e.g. from the Tor batch draw, which unblinds a whole batch at
   * once) into the wallet for `epoch`. Returns the new total held.
   */
  async add(epoch: number, tokens: Token[]): Promise<number> {
    await this.hydrate();
    for (const t of tokens) {
      this.held.push({t: bytesToBase64(t.token), s: bytesToBase64(t.sig), e: epoch});
    }
    this.epoch = epoch;
    await this.persist(true);
    return this.held.length;
  }

  /**
   * Remove and return one token to spend on a post, or null if the wallet is empty. FIFO so the
   * oldest tokens (which the relay may prune first under epoch rotation) are used up first.
   */
  async spend(): Promise<Token | null> {
    await this.hydrate();
    // Empty in memory doesn't mean empty on disk: the on-demand top-up deposits through a separate
    // wallet instance bound to the same storage (see resyncFromStorage). Re-read before giving up.
    if (this.held.length === 0) await this.resyncFromStorage();
    const next = this.held.shift();
    if (!next) return null;
    await this.persist(false);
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
    await this.hydrate();
    // The in-memory list is normally the whole truth, but the on-demand top-up path deposits tokens
    // through a SEPARATE EpochWallet instance bound to the same storage: AppRuntime finds the wallet
    // empty, its host draws over Tor, then this signer retries the spend. Those deposits are invisible
    // to our cached list, so rather than report "exhausted" we re-read the persisted snapshot once —
    // cheap, only on the miss — and try again before giving up. This restores the pre-refactor
    // read-through coherence for the exhaustion path without touching the in-memory hot path.
    if (this.held.length < n) {
      await this.resyncFromStorage();
      if (this.held.length < n) return null;
    }
    const taken = this.held.splice(0, n);
    await this.persist(false);
    return taken.map(t => ({token: base64ToBytes(t.t), sig: base64ToBytes(t.s)}));
  }

  /** Wipe the wallet (duress reset / re-enroll). */
  async clear(): Promise<void> {
    // Let any in-flight hydration settle first so it can't repopulate `held` after we empty it, then
    // reset the in-memory state (marking it hydrated so nothing re-reads the removed storage).
    await this.hydrate();
    this.held = [];
    this.epoch = -1;
    await this.enqueue(async () => {
      await this.storage.removeItem(this.walletKey);
      await this.storage.removeItem(this.epochKey);
    });
  }

  /**
   * Hydrate the in-memory token list + epoch from storage exactly once. Safe to await repeatedly and
   * safe to call concurrently: the in-flight load is shared so overlapping first callers read storage
   * once and then all mutate the same list. A missing/corrupt store yields an empty wallet.
   */
  private hydrate(): Promise<void> {
    if (this.hydrated) return Promise.resolve();
    if (this.hydrating) return this.hydrating;
    this.hydrating = (async () => {
      try {
        const raw = await this.storage.getItem(this.walletKey);
        if (raw) {
          const parsed = JSON.parse(raw) as StoredToken[];
          this.held = Array.isArray(parsed) ? parsed.filter(isStoredToken) : [];
        }
        const rawEpoch = await this.storage.getItem(this.epochKey);
        if (rawEpoch !== null) {
          const n = Number(rawEpoch);
          this.epoch = Number.isInteger(n) ? n : -1;
        }
      } catch {
        // start empty on corrupt/absent storage
      } finally {
        this.hydrated = true;
        this.hydrating = null;
      }
    })();
    return this.hydrating;
  }

  /**
   * Persist a snapshot of the in-memory state. The snapshot (token JSON, and the epoch string when
   * `includeEpoch`) is captured SYNCHRONOUSLY here — at the moment the mutation completed — then the
   * actual storage write is chained after any pending write so the on-disk order matches the
   * mutation order and two writes can never interleave.
   */
  private persist(includeEpoch: boolean): Promise<void> {
    const tokensJson = JSON.stringify(this.held);
    const epochStr = includeEpoch ? String(this.epoch) : null;
    return this.enqueue(async () => {
      await this.storage.setItem(this.walletKey, tokensJson);
      if (epochStr !== null) await this.storage.setItem(this.epochKey, epochStr);
    });
  }

  /**
   * Re-read the persisted token snapshot into the in-memory list. Called only on a spend miss (empty
   * / short), never on the hot path. Tokens can reach the shared storage through a DIFFERENT
   * EpochWallet instance — the on-demand draw tops up the active community's wallet over Tor through
   * its own instance — and those deposits are invisible to this instance's cached list. Reconciling
   * runs THROUGH the write chain so any of our own pending persists have already landed: the snapshot
   * we adopt is therefore never behind our own writes, only ever ahead by another instance's deposit.
   * This is exactly the pre-refactor read-through behaviour, but paid only when a spend would fail.
   */
  private resyncFromStorage(): Promise<void> {
    return this.enqueue(async () => {
      try {
        const raw = await this.storage.getItem(this.walletKey);
        const parsed = raw ? (JSON.parse(raw) as StoredToken[]) : [];
        this.held = Array.isArray(parsed) ? parsed.filter(isStoredToken) : [];
      } catch {
        // keep the current in-memory list on a corrupt/failed read
      }
    });
  }

  /**
   * Serialize a storage task after all previously-enqueued ones. The returned promise reflects THIS
   * task's outcome (so callers still see write errors), while the chain itself swallows rejections so
   * a single transient storage failure doesn't wedge every future persist.
   */
  private enqueue(task: () => Promise<void>): Promise<void> {
    const result = this.writeChain.then(task);
    this.writeChain = result.then(undefined, () => undefined);
    return result;
  }
}

function isStoredToken(v: unknown): v is StoredToken {
  const t = v as StoredToken;
  return !!t && typeof t.t === 'string' && typeof t.s === 'string' && typeof t.e === 'number';
}
