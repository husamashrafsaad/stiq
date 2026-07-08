/**
 * BlindSigner — the write-side seam that turns any outgoing post into a relay-blind post.
 *
 * It implements the same `sign(unsigned) => Promise<Event>` contract as the identity keystore, so
 * it can be dropped in wherever a post/comment/channel message is published without touching the
 * call sites. When the community is provisioned for blind posting (a community key is loaded), it
 * spends wallet tokens and signs with a fresh throwaway key, moving the author's display-name/
 * gradient header out of the plaintext content and into the encrypted attestation. Otherwise it
 * falls back to a normal npub-signed event, so nothing changes until a community opts in.
 *
 * WEIGHT-PRICED tokens: the number of tokens spent is `tokenCost` of the event (one per
 * `bytesPerToken` of chargeable weight, floored at one) — computed identically to the relay so a
 * bigger event (an inline picture / voice clip) transparently spends more tokens. With weight-pricing
 * disabled (bytesPerToken=0, the default) this is exactly one token per post, unchanged. The
 * attribution is built BEFORE pricing so its bytes (which the relay counts) are included in the cost.
 *
 * Out-of-tokens is deliberately a hard error, not a silent fallback: once a community is blind, a
 * post must never quietly go out under the real npub — the caller draws more / surfaces a neutral
 * message instead.
 */
import {generateSecretKey, getPublicKey, type Event} from 'nostr-tools/pure';
import type {UnsignedEvent} from '../keys/keystore';
import {decodeGradientHeader, decodeNameHeader} from '../profile/displayName';
import {encryptForSpace} from '../channels/groupCrypto';
import {getActiveCommunityKey} from './communityKey';
import {getWriteContentKey} from './contentKey';
import {buildAttribution} from './attribution';
import {assembleBlindEvent} from './blindPost';
import {tokenCost, getBytesPerToken} from './tokenCost';
import {TAG_ATTR, TAG_ENC, ENC_NIP44, TAG_KE} from './protocol';
import type {EpochWallet} from './wallet';

/** Thrown when the community is blind but the wallet has no tokens left to spend. */
export class BlindTokensExhausted extends Error {
  constructor() {
    super('no posting tokens left — draw more before posting');
    this.name = 'BlindTokensExhausted';
  }
}

/** What the BlindSigner needs from the identity: a fallback signer + guarded key access. */
export interface BlindSignerDeps {
  /** Normal npub signing, used when the community is not (yet) blind. */
  sign(unsigned: UnsignedEvent): Promise<Event>;
  /** Run fn with the raw secret key (transient) — signs the encrypted attestation. */
  useSecretKey<T>(fn: (sk: Uint8Array) => T): Promise<T>;
}

export class BlindSigner {
  constructor(
    private readonly deps: BlindSignerDeps,
    private readonly wallet: EpochWallet,
  ) {}

  /**
   * Sign `unsigned` as a blind post when provisioned, else as a normal npub event.
   *
   * NOTE: this is gated ONLY on whether a community key is loaded — there is no kind allow-list
   * here or anywhere else in the client. It is the CALLER's job to decide whether a given piece of
   * content should go through this signer at all (e.g. AppRuntime's `feedSigner` wraps this for
   * feed posts/comments/reactions/polls/voice, while channel/live-chat broadcasts are signed with
   * the bound npub directly, matching the relay's own exclusion of those kinds from its blind
   * content set). See ./protocol for the fuller rationale.
   */
  async sign(unsigned: UnsignedEvent): Promise<Event> {
    const communityKey = getActiveCommunityKey();
    if (!communityKey) {
      return this.deps.sign(unsigned); // community not blind yet → unchanged behaviour
    }

    // Lift the display-name / gradient header out of the plaintext body into the (encrypted)
    // attestation, so the relay can't even link posts by name.
    const {name, text} = decodeNameHeader(unsigned.content);
    const gradient = decodeGradientHeader(unsigned.content);
    const clean: UnsignedEvent = {...unsigned, content: text};
    const meta = {...(name ? {name} : {}), ...(gradient ? {gradient} : {})};

    // Seal the BODY under the current content epoch key when the community provisions one, so the
    // relay/host (and anyone who merely reaches the relay) sees ciphertext, not the post text. The
    // attribution is a SEPARATE key (always member-readable), so authorship survives even when the
    // reader hasn't unlocked this epoch. Ships dark: no content key → plaintext, unchanged.
    const wk = getWriteContentKey();
    const sealed: UnsignedEvent = wk
      ? {
          ...clean,
          content: encryptForSpace(clean.content, wk.key),
          tags: [...clean.tags, [TAG_ENC, ENC_NIP44], [TAG_KE, String(wk.epoch)]],
        }
      : clean;

    // Fresh per-post signing key. It becomes the event's public pubkey, so it is NOT secret material
    // and is safe to generate outside the keystore guard.
    const throwaway = generateSecretKey();
    const throwawayPub = getPublicKey(throwaway);
    // Build the encrypted attribution FIRST (needs the real key, under the guard). Its byte size is
    // part of the event weight the relay prices, so it must be known before we compute the cost.
    const attr = await this.deps.useSecretKey(sk =>
      buildAttribution(sk, throwawayPub, communityKey, meta),
    );
    // Weight-priced cost over EXACTLY what the relay charges: the wire content (ciphertext when
    // sealed) + all non-token tags, INCLUDING the attribution. bytesPerToken=0 (default) → exactly
    // one token (ships dark).
    const need = tokenCost(sealed.content, [...sealed.tags, [TAG_ATTR, attr]], getBytesPerToken());
    const tokens = await this.wallet.spendMany(need);
    if (!tokens) throw new BlindTokensExhausted();
    return assembleBlindEvent(sealed, tokens, throwaway, attr);
  }
}
