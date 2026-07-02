/**
 * Blind-post author resolution — the ONE place the feed/moderation layers turn a stored event
 * into its real author.
 *
 * For a blind post (throwaway-signed, `stiq_attr` present) this decrypts the attribution under
 * the active community key to recover the real npub + display name + gradient. For any other
 * event it falls back to `event.pubkey` and the plaintext SOH header, so non-blind posts behave
 * exactly as before. Results are cached by (immutable) event id, since decrypting per feed
 * rebuild would be wasteful.
 *
 * The community key is injected via ./communityKey (setActiveCommunityKey), so no feed signature
 * needs to carry it. Until the key loads (or for a host who never has it) blind posts resolve to
 * their throwaway signer — indistinguishable from anonymous.
 */
import {readBlindAuthor} from './blindPost';
import {getActiveCommunityKey} from './communityKey';
import {isBlindPost} from './blindPost';

export interface ResolvedAuthor {
  /** The author to attribute the event to (real npub for a decrypted blind post). */
  pubkey: string;
  /** Display name from the attestation (blind posts only). */
  name?: string;
  /** Gradient wire form from the attestation (blind posts only). */
  gradient?: string;
  /** True if this is a blind post whose attribution we successfully decrypted. */
  blind: boolean;
}

const _cache = new Map<string, ResolvedAuthor>();

/**
 * Resolve an event's real author. Cheap and idempotent; cached by event id. A blind post whose
 * attribution we cannot read (no key yet, wrong community) resolves to its throwaway signer and
 * is intentionally NOT cached, so it re-resolves once the community key loads.
 */
export function resolveAuthor(event: {id: string; pubkey: string; tags: string[][]}): ResolvedAuthor {
  const cached = _cache.get(event.id);
  if (cached) return cached;

  if (!isBlindPost(event)) {
    const res: ResolvedAuthor = {pubkey: event.pubkey, blind: false};
    if (event.id) _cache.set(event.id, res);
    return res;
  }

  const key = getActiveCommunityKey();
  if (!key) {
    // Blind post, but we can't read it yet — fall back without caching so a later key load fixes it.
    return {pubkey: event.pubkey, blind: false};
  }
  const attr = readBlindAuthor(event, key);
  const res: ResolvedAuthor = attr
    ? {pubkey: attr.pubkey, name: attr.name, gradient: attr.gradient, blind: true}
    : {pubkey: event.pubkey, blind: false};
  if (event.id) _cache.set(event.id, res);
  return res;
}

/** Convenience: the author pubkey to attribute an event to. */
export function resolveAuthorPubkey(event: {id: string; pubkey: string; tags: string[][]}): string {
  return resolveAuthor(event).pubkey;
}

/** Clear the resolver cache (e.g. after the community key changes on re-enrollment). */
export function clearAuthorCache(): void {
  _cache.clear();
}
