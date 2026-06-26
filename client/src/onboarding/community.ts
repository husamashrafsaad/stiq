/**
 * Community bootstrap payload (PLAN.md §3.3). A NON-secret QR a new member scans to learn
 * which relay to use and which issuer to trust. It contains no key material.
 *
 *   stiq:community:1;<relay-onion-ws-url>;<issuer-rsa-public-key-base64-DER>
 */
import {isOnionWsUrl} from '../util/onion';
import type {TagPolicy} from '../feed/tagPolicy';

export const COMMUNITY_PREFIX = 'stiq:community:';
export const COMMUNITY_VERSION = '1';

export interface Community {
  relayUrl: string;
  /**
   * Issuer RSA public key, base64 DER (SPKI), of the *single organizer who issued the
   * invite*. Opaque here; imported by the blind-RSA lib. A community may trust multiple
   * organizers, but a given member blinds their token against exactly one — the relay holds
   * the full trusted issuer set (relay `IssuerPublicKeys`), so the client never needs a list.
   */
  issuerPublicKey: string;
  /** Human-readable community name, shown so a new member recognizes the community. */
  name?: string;
  /** Human-readable organizer label, shown so a new member recognizes the organizer. */
  organizerLabel?: string;
  /**
   * The organizer's Nostr public key (hex), used to address the credential-exchange mailbox
   * (Part B). Absent for legacy `stiq:community:1;…` bootstraps that predate the mailbox.
   */
  organizerPubkey?: string;
  /** Tag policy set by the organizer (embedded in the join code; updated live via kind-30078). */
  tagPolicy?: TagPolicy;
}

export type CommunityResult =
  | {ok: true; community: Community}
  | {ok: false; error: string};

export function encodeCommunity(c: Community): string {
  return `${COMMUNITY_PREFIX}${COMMUNITY_VERSION};${c.relayUrl};${c.issuerPublicKey}`;
}

export function parseCommunity(text: string): CommunityResult {
  const trimmed = text.trim();
  if (!trimmed.startsWith(COMMUNITY_PREFIX)) {
    return {ok: false, error: 'not a stiq community code'};
  }
  const body = trimmed.slice(COMMUNITY_PREFIX.length);
  const firstSep = body.indexOf(';');
  if (firstSep === -1) {
    return {ok: false, error: 'malformed community code'};
  }
  const version = body.slice(0, firstSep);
  if (version !== COMMUNITY_VERSION) {
    return {ok: false, error: `unsupported community version: ${version}`};
  }
  const rest = body.slice(firstSep + 1);
  const secondSep = rest.indexOf(';');
  if (secondSep === -1) {
    return {ok: false, error: 'malformed community code: missing issuer key'};
  }
  const relayUrl = rest.slice(0, secondSep);
  const issuerPublicKey = rest.slice(secondSep + 1);
  if (!isOnionWsUrl(relayUrl)) {
    return {ok: false, error: 'community relay is not an onion address'};
  }
  if (!issuerPublicKey) {
    return {ok: false, error: 'community code missing issuer key'};
  }
  return {ok: true, community: {relayUrl, issuerPublicKey}};
}
