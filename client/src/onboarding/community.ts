/**
 * Community bootstrap payload (PLAN.md §3.3). A NON-secret QR a new member scans to learn
 * which relay to use, which issuer to trust, and (v2) which organizer key roots moderation.
 * It contains no secret key material.
 *
 *   v1: stiq:community:1;<relay-onion-ws-url>;<issuer-rsa-public-key-base64-DER>
 *   v2: stiq:community:2;<relay-onion-ws-url>;<issuer-rsa-public-key-base64-DER>;<organizer-npub>
 *   v3: stiq:community:3;<relay-onion-ws-url>;<issuer-rsa-public-key-base64-DER>;<organizer-npub>;<community-key-base64>
 *
 * The organizer npub is the moderation root of trust: clients honor a dynamic moderator
 * roster and rate-limit policy only when signed by this key (see moderation/organizerConfig).
 * v3 additionally carries the shared community key — the membership secret every member holds to
 * attribute blind posts locally while the relay/host stays blind (see blind-posting, branch
 * claude/unruffled-ritchie-32f612). It is NOT a signing key; it decrypts attribution only.
 */
import {isOnionWsUrl} from '../util/onion';
import type {TagPolicy} from '../feed/tagPolicy';

export const COMMUNITY_PREFIX = 'stiq:community:';
/** Version emitted by encodeCommunity. v1/v2/v3 codes are all accepted on parse. */
export const COMMUNITY_VERSION = '3';
const SUPPORTED_VERSIONS = new Set(['1', '2', '3']);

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
   * (Part B) and to verify live kind-30078 config (tag policy). Absent for legacy
   * `stiq:community:1;…` bootstraps that predate the mailbox.
   */
  organizerPubkey?: string;
  /** Tag policy set by the organizer (embedded in the join code; updated live via kind-30078). */
  tagPolicy?: TagPolicy;
  /** Organizer npub (community-code v2 only). Moderation/limits trust root; absent for v1 codes. */
  organizerNpub?: string;
  /**
   * Shared community key (base64, 32 bytes), community-code v3 only. Every member holds it and
   * uses it to decrypt blind-post attribution — so members attribute posts while the relay/host
   * stays blind. It is the community's membership secret; absent for v1/v2 codes (no blind posts).
   */
  communityKey?: string;
}

export type CommunityResult =
  | {ok: true; community: Community}
  | {ok: false; error: string};

export function encodeCommunity(c: Community): string {
  // v3 carries the community key (5th field); emit it only when both the organizer npub and the
  // key are present, so the positional format stays unambiguous. Otherwise emit a v2 code.
  if (c.organizerNpub && c.communityKey) {
    return `${COMMUNITY_PREFIX}3;${c.relayUrl};${c.issuerPublicKey};${c.organizerNpub};${c.communityKey}`;
  }
  const base = `${COMMUNITY_PREFIX}2;${c.relayUrl};${c.issuerPublicKey}`;
  return c.organizerNpub ? `${base};${c.organizerNpub}` : base;
}

export function parseCommunity(text: string): CommunityResult {
  const trimmed = text.trim();
  if (!trimmed.startsWith(COMMUNITY_PREFIX)) {
    return {ok: false, error: 'not a stiq community code'};
  }
  const parts = trimmed.slice(COMMUNITY_PREFIX.length).split(';');
  const [version, relayUrl, issuerPublicKey, organizerNpub, communityKey] = parts;
  if (!SUPPORTED_VERSIONS.has(version ?? '')) {
    return {ok: false, error: `unsupported community version: ${version}`};
  }
  if (relayUrl === undefined || issuerPublicKey === undefined) {
    return {ok: false, error: 'malformed community code'};
  }
  if (!isOnionWsUrl(relayUrl)) {
    return {ok: false, error: 'community relay is not an onion address'};
  }
  if (!issuerPublicKey) {
    return {ok: false, error: 'community code missing issuer key'};
  }
  if (organizerNpub !== undefined && organizerNpub !== '' && !organizerNpub.startsWith('npub1')) {
    return {ok: false, error: 'community organizer key is not an npub'};
  }
  const community: Community = {relayUrl, issuerPublicKey};
  if (organizerNpub) {
    community.organizerNpub = organizerNpub;
  }
  if (communityKey) {
    community.communityKey = communityKey;
  }
  return {ok: true, community};
}
