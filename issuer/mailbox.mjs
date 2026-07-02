/**
 * Organizer mailbox — the server half of the automated, unlinkable credential exchange
 * (PLAN.md §3.3, smoother-onboarding).
 *
 * Connects to the community relay OVER TOR (SOCKS5) and services enrollment requests:
 *
 *   member ──kind 9020 (blinded token, NIP-44 to organizerPub)──▶ relay
 *   here   ◀──subscribe {kinds:[9020], #p: organizerPub}──────────  relay
 *   here   ── validate+spend invite, blind-sign, NIP-44 to replyPub, mine PoW ──▶ kind 9021
 *
 * The token stays blinded (we never see it); we only ever learn an opaque invite code and a
 * throwaway reply key — never the member's posting npub.
 *
 * Everything is loaded via guarded dynamic import: if `ws` / `socks-proxy-agent` / nostr-tools
 * can't be resolved, the mailbox stays OFF and the dashboard + manual exchange keep working.
 */
import {pathToFileURL} from 'url';
import {join} from 'path';

const KIND_ENROLL_REQUEST = 9020;
const KIND_ENROLL_RESPONSE = 9023;
const KIND_DRAW_REQUEST = 9024;
const KIND_DRAW_RESPONSE = 9025;
const MAILBOX_TTL_SECONDS = 48 * 3600;

/** Count leading zero bits of a hex event id (NIP-13 difficulty). */
function leadingZeroBits(idHex) {
  let count = 0;
  for (const ch of idHex) {
    const n = parseInt(ch, 16);
    if (Number.isNaN(n)) break;
    if (n === 0) { count += 4; continue; }
    for (let mask = 0x8; mask > 0; mask >>= 1) {
      if (n & mask) return count;
      count += 1;
    }
    break;
  }
  return count;
}

/**
 * Start the mailbox loop.
 *
 * @param {object} o
 * @param {string} o.dirname            issuer dir (to resolve client node_modules)
 * @param {string} o.relayUrl           ws://…onion of the community relay
 * @param {Uint8Array} o.organizerSk    organizer Nostr secret key
 * @param {string} o.organizerPub       organizer Nostr public key (hex)
 * @param {(invite:string, blinded:Buffer)=>Promise<Uint8Array>} o.signToken  blind-sign core
 * @param {number} o.enrollPoW          NIP-13 difficulty to mine on responses (match relay)
 * @param {string} [o.socks]            socks proxy URL (default socks5h://127.0.0.1:9050)
 * @param {(msg:string)=>void} [o.log]
 * @returns {Promise<{stop:()=>void}>}
 */
export async function startMailbox(o) {
  const log = o.log || (m => console.log('[mailbox] ' + m));
  const socks = o.socks || process.env.STIQ_TOR_SOCKS || 'socks5h://127.0.0.1:9050';

  let WebSocket, SocksProxyAgent, ntPure, ntNip44;
  try {
    ({default: WebSocket} = await import('ws'));
    ({SocksProxyAgent} = await import('socks-proxy-agent'));
    const base = join(o.dirname, '../client/node_modules/nostr-tools/lib/esm');
    ntPure = await import(pathToFileURL(join(base, 'pure.js')).href);
    ntNip44 = (await import(pathToFileURL(join(base, 'nip44.js')).href)).v2;
  } catch (e) {
    log('disabled — could not load deps (' + (e?.message || e) + ').');
    log('Run `npm install` in issuer/ (adds socks-proxy-agent) to enable the automated mailbox.');
    return {stop() {}};
  }

  const {finalizeEvent, getEventHash} = ntPure;

  /** Mine a `nonce` tag so the (unsigned) event id has >= difficulty leading zero bits. */
  function mine(unsigned, difficulty) {
    let nonce = 0;
    for (;;) {
      const tags = [...unsigned.tags.filter(t => t[0] !== 'nonce'), ['nonce', String(nonce), String(difficulty)]];
      const candidate = {...unsigned, tags};
      if (leadingZeroBits(getEventHash(candidate)) >= difficulty) return candidate;
      nonce += 1;
    }
  }

  async function handleRequest(ws, ev) {
    let replyPubkey;
    try {
      const convKey = ntNip44.utils.getConversationKey(o.organizerSk, ev.pubkey);
      const payload = JSON.parse(ntNip44.decrypt(ev.content, convKey));
      replyPubkey = payload.replyPubkey;
      const blinded = Buffer.from(payload.blindedToken, 'base64');
      const sig = await o.signToken(payload.inviteCode, blinded);
      sendResponse(ws, replyPubkey, {blindSig: Buffer.from(sig).toString('base64')});
      log('signed enrollment for invite ' + payload.inviteCode);
    } catch (e) {
      // Tell the member why (e.g. "invite already used") if we got far enough to know their key.
      if (replyPubkey) sendResponse(ws, replyPubkey, {error: e?.message || 'enrollment failed'});
      log('request error: ' + (e?.message || e));
    }
  }

  // Handle an epoch-token DRAW request: the member proves membership with their (anonymous) blind
  // credential + a batch of blinded tokens; o.drawTokens verifies the credential, enforces the
  // per-credential/per-epoch quota, and blind-signs the batch — all without learning the npub.
  async function handleDraw(ws, ev) {
    let replyPubkey;
    try {
      const convKey = ntNip44.utils.getConversationKey(o.organizerSk, ev.pubkey);
      const payload = JSON.parse(ntNip44.decrypt(ev.content, convKey));
      replyPubkey = payload.replyPubkey;
      const result = await o.drawTokens(payload); // {sigs?} | {error?}
      sendResponse(ws, replyPubkey, result, KIND_DRAW_RESPONSE);
      if (result.sigs) log('drew ' + result.sigs.length + ' tokens for epoch ' + payload.epoch);
    } catch (e) {
      if (replyPubkey) sendResponse(ws, replyPubkey, {error: e?.message || 'draw failed'}, KIND_DRAW_RESPONSE);
      log('draw error: ' + (e?.message || e));
    }
  }

  function sendResponse(ws, replyPubkey, body, kind = KIND_ENROLL_RESPONSE) {
    const now = Math.floor(Date.now() / 1000);
    const convKey = ntNip44.utils.getConversationKey(o.organizerSk, replyPubkey);
    const unsigned = {
      pubkey: o.organizerPub,
      kind,
      created_at: now,
      tags: [['p', replyPubkey], ['expiration', String(now + MAILBOX_TTL_SECONDS)]],
      content: ntNip44.encrypt(JSON.stringify(body), convKey),
    };
    const event = finalizeEvent(mine(unsigned, o.enrollPoW), o.organizerSk);
    ws.send(JSON.stringify(['EVENT', event]));
  }

  let ws = null;
  let stopped = false;
  let reconnectTimer = null;

  function connect() {
    if (stopped) return;
    // Route .onion through Tor's SOCKS proxy; reach a direct ws (e.g. an SSH tunnel to the
    // relay's localhost port) without it, so a Tor-less dashboard host can still service the
    // mailbox. The transport is chosen purely from the URL.
    const isOnion = /\.onion(?::\d+)?(?:\/|$)/i.test(o.relayUrl);
    const wsOpts = isOnion ? {agent: new SocksProxyAgent(socks)} : {};
    ws = new WebSocket(o.relayUrl, wsOpts);
    const subId = 'org-mailbox';

    // Subscribe to enrollment requests and — when a draw handler is wired — token-draw requests.
    const kinds = o.drawTokens ? [KIND_ENROLL_REQUEST, KIND_DRAW_REQUEST] : [KIND_ENROLL_REQUEST];
    ws.on('open', () => {
      log('connected to relay (' + (isOnion ? 'Tor' : 'direct') + '); listening for requests.');
      ws.send(JSON.stringify(['REQ', subId, {kinds, '#p': [o.organizerPub]}]));
    });
    ws.on('message', data => {
      let msg;
      try { msg = JSON.parse(data.toString()); } catch { return; }
      if (msg[0] !== 'EVENT' || msg[1] !== subId) return;
      if (msg[2]?.kind === KIND_ENROLL_REQUEST) void handleRequest(ws, msg[2]);
      else if (msg[2]?.kind === KIND_DRAW_REQUEST && o.drawTokens) void handleDraw(ws, msg[2]);
    });
    ws.on('close', () => { if (!stopped) scheduleReconnect(); });
    ws.on('error', err => { log('socket error: ' + (err?.message || err)); try { ws.close(); } catch {} });
  }

  function scheduleReconnect() {
    if (reconnectTimer) return;
    reconnectTimer = setTimeout(() => { reconnectTimer = null; connect(); }, 5000);
  }

  connect();
  return {
    stop() {
      stopped = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      try { ws?.close(); } catch {}
    },
  };
}
