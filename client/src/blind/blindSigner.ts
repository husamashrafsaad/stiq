/**
 * BlindSigner — the write-side seam that turns any outgoing post into a relay-blind post.
 *
 * It implements the same `sign(unsigned) => Promise<Event>` contract as the identity keystore, so
 * it can be dropped in wherever a post/comment/channel message is published without touching the
 * call sites. When the community is provisioned for blind posting (a community key is loaded), it
 * spends one wallet token and signs with a fresh throwaway key, moving the author's display-name/
 * gradient header out of the plaintext content and into the encrypted attestation. Otherwise it
 * falls back to a normal npub-signed event, so nothing changes until a community opts in.
 *
 * Out-of-tokens is deliberately a hard error, not a silent fallback: once a community is blind, a
 * post must never quietly go out under the real npub — the UI prompts a top-up instead.
 */
import type {Event} from 'nostr-tools/pure';
import type {UnsignedEvent} from '../keys/keystore';
import {decodeGradientHeader, decodeNameHeader} from '../profile/displayName';
import {getActiveCommunityKey} from './communityKey';
import {toBlindEvent} from './blindPost';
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

  /** Sign `unsigned` as a blind post when provisioned, else as a normal npub event. */
  async sign(unsigned: UnsignedEvent): Promise<Event> {
    const communityKey = getActiveCommunityKey();
    if (!communityKey) {
      return this.deps.sign(unsigned); // community not blind yet → unchanged behaviour
    }
    const token = await this.wallet.spend();
    if (!token) throw new BlindTokensExhausted();

    // Lift the display-name / gradient header out of the plaintext body into the (encrypted)
    // attestation, so the relay can't even link posts by name.
    const {name, text} = decodeNameHeader(unsigned.content);
    const gradient = decodeGradientHeader(unsigned.content);
    const clean: UnsignedEvent = {...unsigned, content: text};
    const meta = {...(name ? {name} : {}), ...(gradient ? {gradient} : {})};
    return this.deps.useSecretKey(sk => toBlindEvent(clean, token, sk, communityKey, meta));
  }
}
