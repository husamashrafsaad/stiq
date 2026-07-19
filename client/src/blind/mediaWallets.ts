/**
 * Media token wallets — the member's FOUR per-media blind-token budgets (asks #3/#4).
 *
 * SHIPS DARK. Pictures and audio each get an independent WRITE budget (pays to attach the media to a
 * post) and READ budget (pays to unlock a sealed picture / play a sealed clip). They are structurally
 * IDENTICAL to the posting {@link EpochWallet} and the {@link ReadWallet} — same in-memory
 * source-of-truth, single-flight hydration, serialized write chain, per-slot namespacing, and
 * issuer-key-fingerprint self-heal — each merely bound to a DISTINCT storage base so the four token
 * pools never collide with each other, with the posting pool, or with the content-read pool.
 *
 * Why four separate budgets rather than one: a read token pays to UNLOCK, a write token pays to
 * ATTACH, and pictures vs audio are metered independently so an organizer can price/allow them
 * separately (the per-(credId, purpose, epoch) draw quota is the knob; see organizer-server.mjs
 * `signKeyByPurpose`). Each domain is blind-signed under its own issuer key (`picWriteIssuerPublicKey`
 * … `audReadIssuerPublicKey`, join-code `pwk/prk/awk/ark`), so a token from one domain can never be
 * spent in another — exactly the K_post/K_read separation, extended to media.
 *
 * Per-slot siloing + rebind: like the posting/read wallets, each identity slot holds its OWN media
 * budgets and the runtime rebinds all four to the active slot in lock-step (AppRuntime.rebuildIdentity)
 * and binds each domain's issuer-key fingerprint where the active community's keys resolve
 * (loadActiveCommunityPolicy). Nothing draws or spends these until token domain separation + content
 * sealing are switched on, so they stay empty and untouched today.
 */
import {EpochWallet, walletStorageKeys, type WalletItemBase} from './wallet';
import type {SecureStorage} from '../keys/keystore';
import {Purpose} from '../contracts';

/**
 * The four media token domains (asks #3/#4). The string values are the WIRE `purpose` carried on a
 * draw request and understood by the organizer's `signKeyByPurpose` map — they MUST match verbatim
 * (`picture-write` / `picture-read` / `audio-write` / `audio-read`). Sourced from the shared
 * {@link Purpose} registry (contracts/index.ts, T4.1) so this union can never drift from it.
 */
export type MediaPurpose =
  | typeof Purpose.PictureWrite
  | typeof Purpose.PictureRead
  | typeof Purpose.AudioWrite
  | typeof Purpose.AudioRead;

/** All four media purposes, in a stable order (used to build/iterate the wallet map). */
export const MEDIA_PURPOSES: readonly MediaPurpose[] = [
  Purpose.PictureWrite,
  Purpose.PictureRead,
  Purpose.AudioWrite,
  Purpose.AudioRead,
];

/**
 * SecureStorage item bases — one per media domain, each distinct from the posting wallet's
 * `stiq.wallet.*` and the read wallet's `stiq.readwallet.*` keys so all six token pools coexist in the
 * same store without ever colliding.
 */
export const MEDIA_WALLET_ITEMS: Readonly<Record<MediaPurpose, WalletItemBase>> = {
  [Purpose.PictureWrite]: {
    tokens: 'stiq.picwritewallet.tokens',
    epoch: 'stiq.picwritewallet.epoch',
    keyfp: 'stiq.picwritewallet.keyfp',
  },
  [Purpose.PictureRead]: {
    tokens: 'stiq.picreadwallet.tokens',
    epoch: 'stiq.picreadwallet.epoch',
    keyfp: 'stiq.picreadwallet.keyfp',
  },
  [Purpose.AudioWrite]: {
    tokens: 'stiq.audwritewallet.tokens',
    epoch: 'stiq.audwritewallet.epoch',
    keyfp: 'stiq.audwritewallet.keyfp',
  },
  [Purpose.AudioRead]: {
    tokens: 'stiq.audreadwallet.tokens',
    epoch: 'stiq.audreadwallet.epoch',
    keyfp: 'stiq.audreadwallet.keyfp',
  },
};

/**
 * Construct the four media wallets for a given SecureStorage + per-slot `namespace`, keyed by
 * {@link MediaPurpose}. Mirrors `new EpochWallet(storage, namespace)` / `new ReadWallet(...)` — one
 * instance per domain, each pointed at its own storage base. The runtime rebinds these in lock-step
 * with the posting wallet (AppRuntime.rebuildIdentity) and binds each fingerprint in
 * loadActiveCommunityPolicy.
 */
export function makeMediaWallets(
  storage: SecureStorage,
  namespace = '',
): Map<MediaPurpose, EpochWallet> {
  const wallets = new Map<MediaPurpose, EpochWallet>();
  for (const purpose of MEDIA_PURPOSES) {
    wallets.set(purpose, new EpochWallet(storage, namespace, undefined, MEDIA_WALLET_ITEMS[purpose]));
  }
  return wallets;
}

/**
 * The twelve SecureStorage keys the four media wallets use under `namespace` (each wallet's tokens,
 * last-drawn epoch, and issuer-key fingerprint stamp). Exposed for the per-slot wipe (duress / leave),
 * mirroring {@link readWalletStorageKeys} for the read wallet.
 */
export function mediaWalletStorageKeys(
  namespace: string,
): {tokens: string; epoch: string; keyfp: string}[] {
  return MEDIA_PURPOSES.map(purpose => walletStorageKeys(namespace, MEDIA_WALLET_ITEMS[purpose]));
}
