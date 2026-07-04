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
 * RELIABILITY over Tor (the whole point of the wallet is that it refills invisibly): the draw runs
 * right after a relay (re)connect — a laggy moment where a fresh onion circuit can be slow to open
 * or drop a frame. A single one-shot round-trip therefore fails often enough that a well-meaning
 * member sees an empty wallet. So we RETRY: one signed request + one reply key are built ONCE and
 * replayed across several fresh sockets. This is safe because kinds 9024/9025 are *stored* relay
 * events —
 *   • a lost RESPONSE is recovered by re-subscribing with the same reply key: the relay replays the
 *     9025 the organizer already stored (no re-draw, so no wasted epoch quota), and
 *   • a lost REQUEST is recovered by resending the same event: the organizer dedupes by event id,
 *     so it processes (and charges the quota for) the draw exactly once no matter how many times we
 *     resend.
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
/** Per-attempt wait for the organizer's response before we open a fresh socket and try again. */
const DEFAULT_ATTEMPT_TIMEOUT_MS = 45_000;
/** How many socket attempts before giving up. Each reuses the SAME signed request + reply key. */
const DEFAULT_ATTEMPTS = 4;
/** Pause between attempts — long enough for Tor to pick a fresh circuit, short enough to feel live. */
const DEFAULT_BACKOFF_MS = 3_000;

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms));

/** The enrollment credential a member holds — its anonymous membership proof. */
export interface Credential {
  token: Uint8Array;
  signature: Uint8Array;
}

export interface DrawOptions {
  /** Opens a FRESH (production: Tor-routed) socket to the community relay. Called once per attempt. */
  connect: () => RelaySocket;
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
  /** Per-attempt response timeout (ms). Default 45s. */
  timeoutMs?: number;
  /** Socket attempts before giving up (default 4). The on-demand path passes a smaller budget. */
  attempts?: number;
  /** Backoff between attempts (ms). Default 3s. */
  backoffMs?: number;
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

/** One blinded token plus the state needed to unblind the organizer's signature. */
interface BlindItem {
  prepared: Uint8Array;
  blinded: Uint8Array;
  state: unknown;
}

/**
 * Everything that stays FIXED across retries: the blinded tokens, the single signed request event
 * (so the organizer's id-dedupe charges the quota once), and the reply key (so the relay can replay
 * a stored response to a fresh socket). Built once by prepareSession().
 */
interface DrawSession {
  items: BlindItem[];
  requestEvent: Event;
  replyPubkey: string;
  respConvKey: Uint8Array;
  organizerPubkey: string;
  blindRsa: BlindRsaClient;
}

type AttemptOutcome =
  | {kind: 'ok'; tokens: Token[]}
  | {kind: 'error'; error: string} // fatal (organizer rejected / relay rejected) — stop retrying
  | {kind: 'retry'; error: string}; // transient (timeout / socket died) — try a fresh socket

/** Blind `count` tokens and mine one signed draw request; reused verbatim by every attempt. */
async function prepareSession(opts: DrawOptions, organizerPubkey: string): Promise<DrawSession> {
  const {community, credential, epoch, count, blindRsa, powDifficulty} = opts;

  // Blind `count` fresh tokens, keeping each blinding state so we can unblind the responses.
  const items: BlindItem[] = [];
  for (let i = 0; i < count; i++) {
    items.push(await blindRsa.blind(community.issuerPublicKey, randomBytes(TOKEN_BYTES)));
  }

  // Throwaway mailbox keys — never the posting npub. The reply key is reused across attempts so a
  // response the organizer already stored under it can be replayed to a later socket.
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
  return {items, requestEvent, replyPubkey, respConvKey, organizerPubkey, blindRsa};
}

/**
 * One attempt over one socket: subscribe for the response, (re)send the request on open, and settle
 * on the first of — a decryptable 9025 (tokens or a fatal organizer error), a relay rejection of the
 * request, the socket closing, or the timeout. A 'retry' outcome means "try a fresh socket"; the
 * relay replays any response the organizer already stored, so a lost response still lands.
 */
function runOneAttempt(session: DrawSession, socket: RelaySocket, timeoutMs: number): Promise<AttemptOutcome> {
  return new Promise<AttemptOutcome>(resolve => {
    let settled = false;
    const subId = `draw:${session.replyPubkey.slice(0, 16)}`;

    const done = (o: AttemptOutcome): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket.send(closeMessage(subId));
      } catch {
        /* socket already gone */
      }
      resolve(o);
    };

    const timer = setTimeout(
      () => done({kind: 'retry', error: 'the organizer did not respond in time'}),
      timeoutMs,
    );

    const handleResponse = async (event: Event): Promise<void> => {
      if (!verifyEvent(event) || event.pubkey !== session.organizerPubkey) return;
      let data: DrawResponsePayload;
      try {
        data = JSON.parse(nip44.decrypt(event.content, session.respConvKey)) as DrawResponsePayload;
      } catch {
        return; // not addressed to us / undecryptable — keep waiting
      }
      // An organizer-signed error (bad credential, epoch cap) won't change on retry — surface it.
      if (data.error) return done({kind: 'error', error: data.error});
      const sigs = data.sigs;
      if (!sigs || sigs.length !== session.items.length) return; // malformed — keep waiting
      try {
        const tokens: Token[] = [];
        for (let i = 0; i < session.items.length; i++) {
          const sig = await session.blindRsa.finalize(session.items[i]!.state, base64ToBytes(sigs[i]!));
          tokens.push({token: session.items[i]!.prepared, sig});
        }
        done({kind: 'ok', tokens});
      } catch (e) {
        // Sigs don't match our blinds — a corrupt/foreign reply, not something a retry fixes.
        done({kind: 'error', error: `could not unblind tokens: ${(e as Error)?.message ?? e}`});
      }
    };

    socket.onMessage(raw => {
      const msg = parseRelayMessage(raw);
      if (msg.type === 'EVENT' && msg.subId === subId && msg.event.kind === KIND_DRAW_RESPONSE) {
        void handleResponse(msg.event);
      } else if (msg.type === 'OK' && msg.id === session.requestEvent.id && !msg.accepted) {
        // Same signed event every attempt, so a relay rejection is permanent — don't spin.
        done({kind: 'error', error: `relay rejected the draw request: ${msg.message}`});
      }
    });

    // A dead onion circuit: fail this attempt fast instead of burning the whole per-attempt timeout.
    socket.onClose(() => done({kind: 'retry', error: 'the relay connection closed before a response'}));

    socket.onOpen(() => {
      socket.send(reqMessage(subId, [{kinds: [KIND_DRAW_RESPONSE], '#p': [session.replyPubkey]}]));
      socket.send(eventMessage(session.requestEvent));
    });
  });
}

/** Run the full draw round-trip (with retries) and resolve with the drawn wallet tokens, or a typed failure. */
export async function runTokenDraw(opts: DrawOptions): Promise<DrawResult> {
  const organizerPubkey = opts.community.organizerPubkey;
  if (!organizerPubkey) {
    return {ok: false, error: 'this community has no organizer mailbox'};
  }
  if (opts.count <= 0) return {ok: true, tokens: []};

  const timeoutMs = opts.timeoutMs ?? DEFAULT_ATTEMPT_TIMEOUT_MS;
  const attempts = Math.max(1, opts.attempts ?? DEFAULT_ATTEMPTS);
  const backoffMs = opts.backoffMs ?? DEFAULT_BACKOFF_MS;

  // Build the request + reply key ONCE; every attempt replays them (see the module header).
  const session = await prepareSession(opts, organizerPubkey);

  let lastError = 'the organizer did not respond in time';
  for (let i = 0; i < attempts; i++) {
    let socket: RelaySocket;
    try {
      socket = opts.connect();
    } catch (e) {
      // Tor dropped between attempts — treat as transient and give the next attempt a chance.
      lastError = `could not open a relay connection: ${(e as Error)?.message ?? e}`;
      if (i < attempts - 1) await sleep(backoffMs);
      continue;
    }
    let outcome: AttemptOutcome;
    try {
      outcome = await runOneAttempt(session, socket, timeoutMs);
    } finally {
      try {
        socket.close();
      } catch {
        /* already closed */
      }
    }
    if (outcome.kind === 'ok') return {ok: true, tokens: outcome.tokens};
    if (outcome.kind === 'error') return {ok: false, error: outcome.error};
    lastError = outcome.error;
    if (i < attempts - 1) await sleep(backoffMs);
  }
  return {ok: false, error: lastError, timedOut: true};
}
