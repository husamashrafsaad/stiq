/**
 * Admin-side onboarding (PLAN.md §3.3). Run on an OFFLINE device: generate a fresh
 * keypair, build the invite QR payload, and return the npub the admin must add to the
 * relay's allow list before handing the QR to the user.
 */
import {generateSecretKey, getPublicKey} from 'nostr-tools/pure';
import {nip19} from 'nostr-tools';
import {isOnionWsUrl} from '../util/onion';
import {encodeInvite} from './invite';

export type CreateInviteResult =
  | {ok: true; invite: string; npub: string; nsec: string}
  | {ok: false; error: string};

export function createInvite(relayUrl: string): CreateInviteResult {
  if (!isOnionWsUrl(relayUrl)) {
    return {ok: false, error: 'relay must be an onion ws URL'};
  }
  const sk = generateSecretKey();
  const pubkey = getPublicKey(sk);
  const nsec = nip19.nsecEncode(sk);
  const npub = nip19.npubEncode(pubkey);
  return {ok: true, invite: encodeInvite({nsec, relay: relayUrl}), npub, nsec};
}
