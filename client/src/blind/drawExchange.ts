/**
 * Epoch-token draw over Tor (PLAN.md §3.6). Fills the member's wallet with blind posting tokens
 * without ever revealing which npub is drawing.
 *
 *   member ──kind 9024 (credential + N blinded tokens, NIP-44 to organizer)──▶ relay mailbox
 *   organizer ◀──pickup── verify credential + epoch quota ── blind-sign batch ──
 *   organizer ──kind 9025 (N blind sigs, NIP-44 to reply key)──▶ relay mailbox
 *   member ◀──pickup── unblind ──▶ N wallet tokens
 *
 * Unlinkability: the request is signed by a throwaway EPHEMERAL key (never the posting npub) and
 * the reply is addressed to a second throwaway key. The membership proof is the enrollment
 * CREDENTIAL — itself blind-signed, so the organizer can verify "a real member is drawing" and
 * count draws per credential per epoch, WITHOUT learning which member. And because the posting
 * tokens are blind-signed too, the organizer cannot later link a spent token back to this draw.
 *
 * Mirrors onboarding/exchange.ts (same dedicated-socket + PoW + NIP-44 mailbox pattern).
 */
import {finalizeEvent, generateSecretKey, getPublicKey, verifyEvent, type Event} from 'nostr-tools/pure';
import {v2 as nip44} from 'nostr-tools/nip44';
import type {BlindRsaClient} from '../onboarding/blindrsa';
import type {Community} from '../onboarding/community';
import {mineEventPow} from '../dm/nip13';
import {bytesToBase64, base64ToBytes} from '../util/base64';
import {randomBytes} from '../util/random';
import type {RelaySocket} from '../nostr/socket';
import {reqMessage, eventMessage, closeMessage, parseRelayMessage} from '../nostr/protocol';
import {TOKEN_BYTES} from './blindTokenSource';
import type {Token} from './wallet';

export const KIND_DRAW_REQUEST = 9024;
export const KIND_DRAW_RESPONSE = 9025;

const MAILBOX_TTL_SECONDS = 48 * 3600;
const DEFAULT_TIMEOUT_MS = 90_000;

/** The enrollment credential a member holds — its anonymous membership proof. */
export interface Credential {
  token: Uint8Array;
  signature: Uint8Array;
}

export interface DrawOptions {
  /** A dedicated (production: Tor-routed) socket to the community relay. */
  socket: RelaySocket;
  /** Parsed community — MUST carry `organizerPubkey` (mailbox) and `issuerPublicKey`. */
  community: Community;
  /** The client blind-RSA (blind/finalize). */
  blindRsa: BlindRsaClient;
  /** The member's enrollment credential (proves membership without revealing the npub). */
  credential: Credential;
  /** The issuance epoch to draw for. */
  epoch: number;
  /** How many tokens to draw. */
  count: number;
  /** NIP-13 difficulty to mine on the request (must meet the relay's enroll PoW). */
  powDifficulty: number;
  timeoutMs?: number;
}

export type DrawResult =
  | {ok: true; tokens: Token[]}
  | {ok: false; error: string; timedOut?: boolean};

interface DrawRequestPayload {
  credToken: string; // base64 — membership credential
  credSig: string; // base64
  epoch: number;
  blinded: string[]; // base64 blinded tokens
  replyPubkey: string; // hex — where the organizer addresses the response
}

interface DrawResponsePayload {
  sigs?: string[]; // base64 blind signatures, aligned with `blinded`
  error?: string;
}

/** Run the full draw round-trip and resolve with the drawn wallet tokens, or a typed failure. */
export async function runTokenDraw(opts: DrawOptions): Promise<DrawResult> {
  const {socket, community, credential, epoch, count, blindRsa, powDifficulty} = opts;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const organizerPubkey = community.organizerPubkey;
  if (!organizerPubkey) {
    return {ok: false, error: 'this community has no organizer mailbox'};
  }
  if (count <= 0) return {ok: true, tokens: []};

  // 1. Blind `count` fresh tokens, keeping each blinding state so we can unblind the responses.
  const items: {prepared: Uint8Array; blinded: Uint8Array; state: unknown}[] = [];
  for (let i = 0; i < count; i++) {
    items.push(await blindRsa.blind(community.issuerPublicKey, randomBytes(TOKEN_BYTES)));
  }

  // 2. Throwaway mailbox keys — never the posting npub.
  const reqSk = generateSecretKey();
  const replySk = generateSecretKey();
  const replyPubkey = getPublicKey(replySk);

  const payload: DrawRequestPayload = {
    credToken: bytesToBase64(credential.token),
    credSig: bytesToBase64(credential.signature),
    epoch,
    blinded: items.map(it => bytesToBase64(it.blinded)),
    replyPubkey,
  };
  const reqConvKey = nip44.utils.getConversationKey(reqSk, organizerPubkey);
  const now = Math.floor(Date.now() / 1000);
  // Async miner (native StiqPow when present; chunked-yield JS fallback otherwise). The token
  // top-up runs right after relay connect — a laggy moment — so we must NOT busy-loop the JS thread
  // here. Identical nonce-tag/difficulty semantics to the old sync mineEvent (see nip13.ts).
  const mined = await mineEventPow(
    {
      pubkey: getPublicKey(reqSk),
      kind: KIND_DRAW_REQUEST,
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

  const respConvKey = nip44.utils.getConversationKey(replySk, organizerPubkey);
  return new Promise<DrawResult>(resolve => {
    let settled = false;
    const subId = `draw:${replyPubkey.slice(0, 16)}`;

    const finish = (r: DrawResult): void => {
      if (settled) return;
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
      if (!verifyEvent(event) || event.pubkey !== organizerPubkey) return;
      let data: DrawResponsePayload;
      try {
        data = JSON.parse(nip44.decrypt(event.content, respConvKey)) as DrawResponsePayload;
      } catch {
        return; // not addressed to us / undecryptable — keep waiting
      }
      if (data.error) return finish({ok: false, error: data.error});
      const sigs = data.sigs;
      if (!sigs || sigs.length !== items.length) return; // malformed — keep waiting
      try {
        const tokens: Token[] = [];
        for (let i = 0; i < items.length; i++) {
          const sig = await blindRsa.finalize(items[i]!.state, base64ToBytes(sigs[i]!));
          tokens.push({token: items[i]!.prepared, sig});
        }
        finish({ok: true, tokens});
      } catch (e) {
        finish({ok: false, error: `could not unblind tokens: ${(e as Error)?.message ?? e}`});
      }
    };

    socket.onMessage(raw => {
      const msg = parseRelayMessage(raw);
      if (msg.type === 'EVENT' && msg.subId === subId && msg.event.kind === KIND_DRAW_RESPONSE) {
        void handleResponse(msg.event);
      } else if (msg.type === 'OK' && msg.id === requestEvent.id && !msg.accepted) {
        finish({ok: false, error: `relay rejected the draw request: ${msg.message}`});
      }
    });

    const send = (): void => {
      socket.send(reqMessage(subId, [{kinds: [KIND_DRAW_RESPONSE], '#p': [replyPubkey]}]));
      socket.send(eventMessage(requestEvent));
    };
    socket.onOpen(send);
  });
}
