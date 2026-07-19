/**
 * SpaceWallet — the member's stash of blind SPACE-WRITE tokens (tokens-everywhere).
 *
 * SHIPS DARK. Structurally IDENTICAL to the posting-token {@link EpochWallet} — same in-memory
 * source-of-truth, single-flight hydration, serialized write chain, per-slot namespacing, and
 * issuer-key fingerprint self-heal — bound to its OWN storage base so space-write tokens never
 * collide with the posting, read, or media pools.
 *
 * A space-write token pays to publish BOUND-NPUB space content: channel messages (1311), group
 * chat/replies (9/12), channel/group reactions (identity-signed kind 7), and DM gift wraps (1059).
 * The event stays signed by the member's real npub (role gating + attribution intact — or the
 * wrap's ephemeral key for DMs); the attached tokens prove the anti-spam price was paid without
 * revealing WHOSE tokens they are. Tokens are drawn over Tor via `runTokenDraw({purpose:
 * Purpose.SpaceWrite})` under the community's K_spacewrite (`spaceWriteIssuerPublicKey`, join-code
 * `swk`), falling back to the single issuer key like every other domain. Space-write is a WRITE
 * purpose: its draws NEVER carry a reader-auth, so — exactly like posting-token draws — the
 * organizer cannot tell whose space tokens it signs and cannot selectively refuse them. Writing
 * stays uncensorable everywhere.
 *
 * Nothing draws or spends these until the relay advertises `space_tokens_required`, so this wallet
 * stays empty and untouched today.
 */
import {EpochWallet, walletStorageKeys, type WalletItemBase} from './wallet';
import type {SecureStorage} from '../keys/keystore';

/**
 * The space wallet's SecureStorage item base — distinct from every other wallet's keys so all
 * token pools coexist in the same store without ever colliding.
 */
export const SPACE_WALLET_ITEMS: WalletItemBase = {
  tokens: 'stiq.spacewallet.tokens',
  epoch: 'stiq.spacewallet.epoch',
  keyfp: 'stiq.spacewallet.keyfp',
};

/**
 * The three SecureStorage keys the space wallet uses under `namespace` (tokens, last-drawn epoch,
 * issuer-key fingerprint stamp). Exposed for the per-slot wipe (duress / leave), mirroring
 * {@link walletStorageKeys} for the posting wallet.
 */
export function spaceWalletStorageKeys(namespace: string): {tokens: string; epoch: string; keyfp: string} {
  return walletStorageKeys(namespace, SPACE_WALLET_ITEMS);
}

/**
 * The member's blind SPACE-WRITE-token wallet. Same API and semantics as {@link EpochWallet}
 * (draw / add / spend / spendMany / count / setKeyFingerprint / clear), only pointed at the
 * space-token storage base.
 */
export class SpaceWallet extends EpochWallet {
  constructor(storage: SecureStorage, namespace = '', keyFingerprint?: string) {
    super(storage, namespace, keyFingerprint, SPACE_WALLET_ITEMS);
  }
}
