/**
 * ReadWallet — the member's stash of blind READ tokens (content-encryption read meter, C7).
 *
 * SHIPS DARK. Structurally IDENTICAL to the posting-token {@link EpochWallet} — same in-memory
 * source-of-truth, same single-flight hydration, same serialized write chain, same per-slot
 * namespacing, and the same issuer-key fingerprint self-heal — it is literally an EpochWallet bound
 * to a DIFFERENT storage base so its tokens never collide with the posting-token pool. The two are
 * separate metered budgets: a posting token pays to WRITE, a read token pays to UNLOCK a sealed
 * content epoch (see ../blind/readUnlock, ../blind/contentKey). Read tokens are drawn over Tor via
 * `runTokenDraw({purpose:'read'})` and blind-signed under the community's K_read (`readIssuerPublicKey`)
 * — so, exactly like posting tokens, they are unlinkable to the npub and the wallet self-heals across
 * a K_read rotation / domain-sep cutover by discarding a batch stamped with a different key.
 *
 * Per-slot siloing: like the posting wallet, each account (identity slot) holds its OWN read budget —
 * a read-unlock is a per-member metered capability, so a sibling account in the same community pays
 * for its own epoch windows. The runtime rebinds this wallet to the active slot in lock-step with the
 * posting wallet (see AppRuntime.rebuildIdentity) and binds its K_read fingerprint where the active
 * community's keys are resolved (loadActiveCommunityPolicy).
 *
 * Because nothing draws or spends read tokens until the caps content-encryption flag is on (the whole
 * unlock path is gated in AppRuntime.unlockContentEpoch), this wallet stays empty and untouched today.
 */
import {EpochWallet, walletStorageKeys, type WalletItemBase} from './wallet';
import type {SecureStorage} from '../keys/keystore';

/**
 * The read wallet's SecureStorage item base — distinct from the posting wallet's `stiq.wallet.*` keys
 * so the two token pools coexist in the same store without ever colliding.
 */
export const READ_WALLET_ITEMS: WalletItemBase = {
  tokens: 'stiq.readwallet.tokens',
  epoch: 'stiq.readwallet.epoch',
  keyfp: 'stiq.readwallet.keyfp',
};

/**
 * The three SecureStorage keys the read wallet uses under `namespace` (its tokens, last-drawn epoch,
 * and issuer-key fingerprint stamp). Exposed for the per-slot wipe (duress / leave), mirroring
 * {@link walletStorageKeys} for the posting wallet.
 */
export function readWalletStorageKeys(namespace: string): {tokens: string; epoch: string; keyfp: string} {
  return walletStorageKeys(namespace, READ_WALLET_ITEMS);
}

/**
 * The member's blind READ-token wallet. Same API and semantics as {@link EpochWallet} (draw / add /
 * spend / spendMany / count / setKeyFingerprint / clear), only pointed at the read-token storage base.
 */
export class ReadWallet extends EpochWallet {
  constructor(storage: SecureStorage, namespace = '', keyFingerprint?: string) {
    super(storage, namespace, keyFingerprint, READ_WALLET_ITEMS);
  }
}
