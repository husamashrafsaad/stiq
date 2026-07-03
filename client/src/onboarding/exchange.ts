/**
 * Automated credential exchange over Tor (PLAN.md §3.3, smoother-onboarding).
 *
 * Replaces the manual "copy the request code to the organizer, paste their response" dance
 * with a store-and-forward mailbox on the relay:
 *
 *   member ──kind 9020 (blinded token, NIP-44 to organizer)──▶ relay mailbox
 *   organizer ◀──pickup── blind-signs ──kind 9021 (sig, NIP-44 to reply key)──▶ relay mailbox
 *   member ◀──pickup── unblind ──▶ credential
 *
 * Unlinkability (same guarantees as the manual flow):
 *  - the token is blinded the whole way — the organizer never sees it;
 *  - the request is signed by a throwaway EPHEMERAL key and the reply is addressed to a second
 *    throwaway key, neither of which is the member's posting npub;
 *  - binding is still deferred + timestamp-jittered + user-paced (pendingBind / enrollment.ts),
 *    so the moment a new npub appears on the relay stays decorrelated from issuance.
 *
 * This drives a *dedicated* RelaySocket (so it never clobbers the feed client's single message
 * handler). In production the caller hands it a fresh Tor-routed socket to the community relay;
 * tests inject the in-memory fake.
 */
import {finalizeEvent, generateSecretKey, getPublicKey, verifyEvent, type Event} from 'nostr-tools/pure';
import {v2 as nip44} from 'nostr-tools/nip44';
import {Enrollment, RESP_PREFIX, type Session} from './enrollment';
import type {BlindRsaClient} from './blindrsa';
import type {Community} from './community';
import {mineEventPow} from '../dm/nip13';
import {bytesToBase64} from '../util/base64';
import type {RelaySocket} from '../nostr/socket';
import {reqMessage, eventMessage, closeMessage, parseRelayMessage} from '../nostr/protocol';

export const KIND_ENROLL_REQUEST = 9020;
export const KIND_ENROLL_RESPONSE = 9023;

/** NIP-40 expiration: the relay may drop the mailbox event after this, so it self-purges. */
const MAILBOX_TTL_SECONDS = 48 * 3600;
const DEFAULT_TIMEOUT_MS = 90_000;

export type ExchangeResult =
  | {ok: true; session: Session}
  | {ok: false; error: string; timedOut?: boolean};

export interface ExchangeOptions {
  /** A dedicated, (production: Tor-routed) socket to the community relay. */
  socket: RelaySocket;
  /** Parsed community — MUST carry `organizerPubkey` (the mailbox recipient). */
  community: Community;
  inviteCode: string;
  blindRsa: BlindRsaClient;
  /** NIP-13 difficulty to mine on the request (must meet the relay's enroll PoW). */
  powDifficulty: number;
  /** Overall deadline before falling back to the manual exchange. */
  timeoutMs?: number;
}

/** Request payload (NIP-44 encrypted to the organizer). */
interface EnrollRequestPayload {
  inviteCode: string;
  blindedToken: string; // base64
  replyPubkey: string; // hex — where the organizer addresses the response
}

/** Response payload (NIP-44 encrypted to the reply key). */
interface EnrollResponsePayload {
  blindSig?: string; // base64
  error?: string;
}

/**
 * Run the full round-trip and resolve with the enrolled session, or a typed failure the UI can
 * turn into a "use manual exchange" fallback (`timedOut` distinguishes "no organizer" from a
 * hard error).
 */
export async function runCredentialExchange(opts: ExchangeOptions): Promise<ExchangeResult> {
  const {socket, community, inviteCode, blindRsa, powDifficulty} = opts;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const organizerPubkey = community.organizerPubkey;
  if (!organizerPubkey) {
    return {ok: false, error: 'this community has no organizer mailbox — use manual exchange'};
  }

  // 1. On-device key + blinded token (the same machinery the manual flow uses).
  const {enrollment, blinded} = await Enrollment.begin(community, blindRsa, inviteCode);

  // 2. Throwaway mailbox keys — NEVER the posting key. One signs the request; the other is the
  //    address the organizer encrypts the response to and we listen on.
  const reqSk = generateSecretKey();
  const replySk = generateSecretKey();
  const replyPubkey = getPublicKey(replySk);

  // 3. Encrypt the request to the organizer and mine the kind-9020 envelope.
  const payload: EnrollRequestPayload = {
    inviteCode,
    blindedToken: bytesToBase64(blinded),
    replyPubkey,
  };
  const reqConvKey = nip44.utils.getConversationKey(reqSk, organizerPubkey);
  const now = Math.floor(Date.now() / 1000);
  // Mine the enroll PoW through the native hardware miner when available (sub-second, off the JS
  // thread), falling back to the chunked-yield pure-JS miner otherwise — same difficulty/tag
  // semantics as the old synchronous mineEvent, just no longer freezing the JS thread on-device.
  const mined = await mineEventPow(
    {
      pubkey: getPublicKey(reqSk),
      kind: KIND_ENROLL_REQUEST,
      created_at: now,
      tags: [
        ['p', organizerPubkey],
        ['expiration', String(now + MAILBOX_TTL_SECONDS)],
      ],
      content: nip44.encrypt(JSON.stringify(payload), reqConvKey),
    },
    powDifficulty,
  );
  const requestEvent = finalizeEvent(
    {kind: mined.kind, created_at: mined.created_at, tags: mined.tags, content: mined.content},
    reqSk,
  );

  // 4. Subscribe for the response, publish the request, await the round-trip.
  const respConvKey = nip44.utils.getConversationKey(replySk, organizerPubkey);
  return new Promise<ExchangeResult>(resolve => {
    let settled = false;
    const subId = `enroll:${replyPubkey.slice(0, 16)}`;

    const finish = (r: ExchangeResult): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      try {
        socket.send(closeMessage(subId));
      } catch {
        /* socket already gone */
      }
      resolve(r);
    };

    const timer = setTimeout(
      () => finish({ok: false, error: 'the organizer did not respond in time', timedOut: true}),
      timeoutMs,
    );

    const handleResponse = async (event: Event): Promise<void> => {
      // Authenticate the responder: a valid signature from the organizer's own key.
      if (!verifyEvent(event) || event.pubkey !== organizerPubkey) {
        return;
      }
      let data: EnrollResponsePayload;
      try {
        data = JSON.parse(nip44.decrypt(event.content, respConvKey)) as EnrollResponsePayload;
      } catch {
        return; // not addressed to us / undecryptable — keep waiting
      }
      if (data.error) {
        finish({ok: false, error: data.error});
        return;
      }
      if (!data.blindSig) {
        return;
      }
      const result = await enrollment.complete(RESP_PREFIX + data.blindSig);
      finish(result.ok ? {ok: true, session: result.session} : {ok: false, error: result.error});
    };

    socket.onMessage(raw => {
      const msg = parseRelayMessage(raw);
      if (msg.type === 'EVENT' && msg.subId === subId && msg.event.kind === KIND_ENROLL_RESPONSE) {
        void handleResponse(msg.event);
      } else if (msg.type === 'OK' && msg.id === requestEvent.id && !msg.accepted) {
        finish({ok: false, error: `relay rejected the enrollment request: ${msg.message}`});
      }
    });

    const send = (): void => {
      socket.send(reqMessage(subId, [{kinds: [KIND_ENROLL_RESPONSE], '#p': [replyPubkey]}]));
      socket.send(eventMessage(requestEvent));
    };
    // Send once the socket is open. If it is already open the caller will have nothing to fire
    // onOpen, so also send immediately is unsafe (double send); rely on onOpen for ordering.
    socket.onOpen(send);
  });
}
