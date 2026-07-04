/**
 * Blind-posting protocol — shared vocabulary (PLAN.md §3.3/§3.6 generalized to all content).
 *
 * A "blind post" is an ordinary content event (note/comment/article/channel message) that is
 * signed by a FRESH throwaway key — never the author's real npub — so the relay (and any
 * volunteer host) can never tell which npub authored it, nor link two posts to one author. It
 * carries three extra tags:
 *
 *   ['stiq_token', base64(token)]  — a blind-signed anti-spam token (one per post)
 *   ['stiq_sig',   base64(sig)]    — the issuer's RSA blind signature over `token`
 *   ['stiq_attr',  base64(ct)]     — the author's identity, ENCRYPTED to the community key
 *
 * The relay verifies the (token, sig) pair against the published issuer public key and refuses
 * a token it has already seen (spent-set) — that is the whole admission decision for a post. It
 * never reads `stiq_attr`. Community MEMBERS (who hold the community key) decrypt `stiq_attr` to
 * recover the real author for profiles, threads and moderation; a host cannot.
 *
 * Tokens are publish-only and cannot be revoked: because they are blind-signed, not even the
 * organizer can link a token to an npub, so no one can selectively kill a member's posting
 * ability. Moderation is advisory-only (see ../moderation): mods never remove anything, they
 * broadcast signed events that tell clients to render a given author's posts in the mod log.
 */

/** Tag carrying the base64 anti-spam token (shared with the legacy kind-9011 binding). */
export const TAG_TOKEN = 'stiq_token';
/** Tag carrying the base64 issuer blind signature over the token. */
export const TAG_SIG = 'stiq_sig';
/** Tag carrying the base64 NIP-44 ciphertext of the author attestation (see ./attribution). */
export const TAG_ATTR = 'stiq_attr';

/**
 * Content-encryption markers on a blind post whose BODY is sealed under a content epoch key (see
 * ./contentKey). `['encrypted','nip44']` marks the content as NIP-44 ciphertext and `['ke', E]`
 * names the epoch key needed to decrypt it — matching the private-space convention so the relay
 * cannot tell a members-only post apart from any other encrypted event. Absent on a plaintext post.
 */
export const TAG_ENC = 'encrypted';
export const ENC_NIP44 = 'nip44';
export const TAG_KE = 'ke';

/**
 * Kind of the internal author "attestation" that lives ENCRYPTED inside a `stiq_attr` tag. It is
 * a normal Nostr event signed by the author's real key, but it is NEVER published to a relay on
 * its own — it only ever travels as ciphertext, so its kind is arbitrary and outside every
 * subscribed range. It binds the real npub to this post's throwaway key (see ./attribution).
 */
export const KIND_ATTESTATION = 27_555;

/** Tag inside the attestation committing to the post's throwaway pubkey (prevents replay). */
export const ATTR_BIND = 'bind';
/** Tag inside the attestation carrying the author's chosen display name. */
export const ATTR_NAME = 'nm';
/** Tag inside the attestation carrying the author's gradient-identity wire form. */
export const ATTR_GRAD = 'g';

/**
 * Content kinds that become blind posts (throwaway-signed + token-gated) instead of being
 * signed by a bound npub. Mirrors the client's feed/comment/channel kinds. DMs (1059) are
 * already ephemeral + PoW-gated and are intentionally excluded.
 */
export const BLIND_CONTENT_KINDS: readonly number[] = [
  1, // note
  1111, // NIP-22 comment
  7, // reaction
  30023, // long-form article
  42, // channel message (NIP-28)
  1311, // live chat
  1068, // poll
  1018, // poll response
  1222, // voice message
  1244, // voice message (reply)
];

/** True if `kind` is content that should be posted blind rather than under a bound npub. */
export function isBlindContentKind(kind: number): boolean {
  return BLIND_CONTENT_KINDS.includes(kind);
}

/**
 * Epoch length for token issuance (seconds). Tokens are drawn per-epoch and the organizer caps
 * how many a member may draw each epoch; a day is a reasonable default (short enough to bound the
 * spent-set / hoarding, long enough that a phone tops up rarely).
 */
export const EPOCH_SECONDS = 86_400;

/** The current issuance epoch (a day index). */
export function currentEpoch(nowMs: number = Date.now()): number {
  return Math.floor(nowMs / 1000 / EPOCH_SECONDS);
}
