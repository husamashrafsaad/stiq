/**
 * Stiq Organizer Dashboard — local-only community management console.
 *
 * Features:
 *   - Member invite codes (STIQ-XXXX-XXXX), single-use, with QR display
 *   - Community code display (relay + issuer pub key) with QR
 *   - Blind-signing enrollment requests (step 2 of 4-step onboarding flow)
 *   - Moderator npub management with TypeScript export
 *
 * Usage: node organizer-server.mjs [port]   (default 7799)
 * Then open http://localhost:7799 in a browser on this machine only.
 */

import {createServer} from 'http';
import {readFileSync, writeFileSync, existsSync} from 'fs';
import {fileURLToPath, pathToFileURL} from 'url';
import {dirname, join} from 'path';
import QRCode from 'qrcode';
import {organizerIdentity, signRoster, signLimits, publish} from './organizer-nostr.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT = parseInt(process.argv[2] ?? '7799', 10);

const RELAY_ONION  = 'ws://3uuljqeievngydytuwjxviz4wjf3pjajqpxjv722pnjtbym5jq7iayyd.onion';
// Where organizer config (roster + limits) is published. Defaults to the onion; set RELAY_WS to
// a directly-reachable ws (e.g. ws://127.0.0.1:3334 when co-located, or an SSH tunnel) so the
// dashboard host — which has no Tor — can reach the relay.
const RELAY_WS     = process.env.RELAY_WS || RELAY_ONION;
const PEM_PATH     = join(__dirname, 'issuer_private.pem');
const PUB_PATH     = join(__dirname, 'issuer_public.b64');
const INVITES_PATH = join(__dirname, 'invites.json');
const MODS_PATH    = join(__dirname, 'moderators.json');
const LIMITS_PATH  = join(__dirname, 'limits.json');

// Default rate-limit policy (0 = unlimited). Tunable in the Limits panel.
const DEFAULT_LIMITS = {
  posts:    {daily: 20,  weekly: 100, monthly: 300},
  comments: {daily: 100, weekly: 500, monthly: 1500},
  channel:  {daily: 50,  weekly: 250, monthly: 750},
  dm_global_per_min: 60,
  exempt_moderators: true,
};

// ── Keys ──────────────────────────────────────────────────────────────────────

const issuerPubKeyB64 = readFileSync(PUB_PATH, 'utf8').trim();
// Organizer Nostr key is the moderation trust root; generated + persisted on first run.
const organizer       = organizerIdentity();
// Community code v2 carries the organizer npub so members learn the moderation trust root.
const communityCode   = 'stiq:community:2;' + RELAY_ONION + ';' + issuerPubKeyB64 + ';' + organizer.npub;

const pemText = readFileSync(PEM_PATH, 'utf8')
  .replace(/-----BEGIN PRIVATE KEY-----/, '')
  .replace(/-----END PRIVATE KEY-----/, '')
  .replace(/\s+/g, '');

const privateKey = await crypto.subtle.importKey(
  'pkcs8', Buffer.from(pemText, 'base64'),
  {name: 'RSA-PSS', hash: 'SHA-384'}, true, ['sign'],
);

const blindrsaPath = join(__dirname, '../client/node_modules/@cloudflare/blindrsa-ts/lib/src/index.js');
const {RSABSSA} = await import(pathToFileURL(blindrsaPath).href);
const suite = RSABSSA.SHA384.PSS.Deterministic();

// ── Invites ───────────────────────────────────────────────────────────────────

const CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function makeCode() {
  const rand = n => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => CHARS[b % 32]).join('');
  return 'STIQ-' + rand(4) + '-' + rand(4);
}
function loadInvites() {
  try { return existsSync(INVITES_PATH) ? JSON.parse(readFileSync(INVITES_PATH, 'utf8')) : {}; }
  catch { return {}; }
}
function saveInvites(inv) { writeFileSync(INVITES_PATH, JSON.stringify(inv, null, 2) + '\n'); }

// ── Moderators ────────────────────────────────────────────────────────────────

function loadMods() {
  try { return existsSync(MODS_PATH) ? JSON.parse(readFileSync(MODS_PATH, 'utf8')) : []; }
  catch { return []; }
}
function saveMods(list) { writeFileSync(MODS_PATH, JSON.stringify(list, null, 2) + '\n'); }

// ── Limits ────────────────────────────────────────────────────────────────────

function loadLimits() {
  try { return existsSync(LIMITS_PATH) ? JSON.parse(readFileSync(LIMITS_PATH, 'utf8')) : {...DEFAULT_LIMITS}; }
  catch { return {...DEFAULT_LIMITS}; }
}
function saveLimits(l) { writeFileSync(LIMITS_PATH, JSON.stringify(l, null, 2) + '\n'); }

// ── Blind sign ────────────────────────────────────────────────────────────────

async function blindSign(requestCode) {
  const prefix = 'stiq:cred-req:1;';
  if (!requestCode.startsWith(prefix)) throw new Error('Not a valid stiq request code');
  const body = requestCode.slice(prefix.length);
  const semi = body.indexOf(';');
  if (semi === -1) throw new Error('Missing invite code in request — update the app');
  const inviteCode = body.slice(0, semi);
  const blindedB64 = body.slice(semi + 1);

  const inv = loadInvites();
  if (!inv[inviteCode])     throw new Error('Invite code not found: ' + inviteCode);
  if (inv[inviteCode].used) throw new Error('Invite code already used');
  inv[inviteCode].used   = true;
  inv[inviteCode].usedAt = new Date().toISOString();
  saveInvites(inv);

  const blindSig    = await suite.blindSign(privateKey, Buffer.from(blindedB64, 'base64'));
  const sigB64      = Buffer.from(blindSig).toString('base64');
  const responseCode = 'stiq:cred-resp:1;' + sigB64;
  const responseUrl  = 'stiq://cred-resp?data=' + encodeURIComponent(sigB64);
  return {responseCode, responseUrl};
}

// ── HTTP helpers ──────────────────────────────────────────────────────────────

function json(res, data, status = 200) {
  res.writeHead(status, {'Content-Type': 'application/json'});
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((ok, fail) => {
    let d = '';
    req.on('data', c => { d += c; });
    req.on('end', () => ok(d));
    req.on('error', fail);
  });
}

function serveFile(res, filePath, contentType) {
  try {
    res.writeHead(200, {'Content-Type': contentType, 'Cache-Control': 'no-store'});
    res.end(readFileSync(filePath));
  } catch {
    res.writeHead(404); res.end('Not found');
  }
}

// ── Server ────────────────────────────────────────────────────────────────────

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost:' + PORT);

  // Static UI files
  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
    return serveFile(res, join(__dirname, 'organizer.html'), 'text/html; charset=utf-8');
  }
  if (req.method === 'GET' && url.pathname === '/organizer-ui.js') {
    return serveFile(res, join(__dirname, 'organizer-ui.js'), 'text/javascript');
  }
  if (req.method === 'GET' && url.pathname === '/jsqr.js') {
    return serveFile(res, join(__dirname, 'node_modules/jsqr/dist/jsQR.js'), 'text/javascript');
  }

  // API
  if (req.method === 'GET' && url.pathname === '/api/community-code') {
    return json(res, {communityCode, relayOnion: RELAY_ONION, issuerPubKey: issuerPubKeyB64, organizerNpub: organizer.npub});
  }

  if (req.method === 'GET' && url.pathname === '/api/organizer-key') {
    return json(res, {npub: organizer.npub, relayWs: RELAY_WS});
  }

  if (req.method === 'GET' && url.pathname === '/api/qr') {
    const data = url.searchParams.get('data');
    if (!data) { res.writeHead(400); return res.end('Missing data'); }
    try {
      const svg = await QRCode.toString(decodeURIComponent(data), {
        type: 'svg', errorCorrectionLevel: 'M', margin: 1,
      });
      res.writeHead(200, {'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store'});
      return res.end(svg);
    } catch (e) { res.writeHead(500); return res.end(e.message); }
  }

  if (req.method === 'POST' && url.pathname === '/api/invite') {
    const code = makeCode();
    const inv  = loadInvites();
    inv[code]  = {used: false, createdAt: new Date().toISOString()};
    saveInvites(inv);
    return json(res, {code});
  }

  if (req.method === 'GET' && url.pathname === '/api/invites') {
    return json(res, {invites: loadInvites()});
  }

  if (req.method === 'DELETE' && url.pathname.startsWith('/api/invite/')) {
    const code = decodeURIComponent(url.pathname.slice('/api/invite/'.length));
    const inv  = loadInvites();
    delete inv[code];
    saveInvites(inv);
    return json(res, {ok: true});
  }

  if (req.method === 'POST' && url.pathname === '/api/sign') {
    try {
      const {requestCode} = JSON.parse(await readBody(req));
      const result = await blindSign(requestCode.trim());
      return json(res, result);
    } catch (e) {
      return json(res, {error: e.message}, 400);
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/moderators') {
    return json(res, {moderators: loadMods()});
  }

  if (req.method === 'POST' && url.pathname === '/api/moderators') {
    try {
      const {npub} = JSON.parse(await readBody(req));
      if (!npub || !npub.startsWith('npub1')) {
        return json(res, {error: 'Must be a valid npub1… string.'}, 400);
      }
      const mods = loadMods();
      if (!mods.includes(npub)) { mods.push(npub); saveMods(mods); }
      return json(res, {moderators: mods});
    } catch (e) { return json(res, {error: e.message}, 400); }
  }

  if (req.method === 'DELETE' && url.pathname.startsWith('/api/moderators/')) {
    const npub = decodeURIComponent(url.pathname.slice('/api/moderators/'.length));
    const mods = loadMods().filter(n => n !== npub);
    saveMods(mods);
    return json(res, {moderators: mods});
  }

  // Sign + publish the current moderator roster as a kind-30078 stiq:moderators event.
  if (req.method === 'POST' && url.pathname === '/api/moderators/publish') {
    try {
      const event  = signRoster(loadMods());
      const result = await publish(event, RELAY_WS);
      return json(res, {ok: result.ok, message: result.message, event});
    } catch (e) { return json(res, {error: e.message}, 500); }
  }

  // Limits: GET current policy, POST to update + sign + publish a kind-30078 stiq:limits event.
  if (req.method === 'GET' && url.pathname === '/api/limits') {
    return json(res, {limits: loadLimits()});
  }
  if (req.method === 'POST' && url.pathname === '/api/limits') {
    try {
      const limits = JSON.parse(await readBody(req));
      saveLimits(limits);
      const event  = signLimits(limits);
      const result = await publish(event, RELAY_WS);
      return json(res, {ok: result.ok, message: result.message, limits, event});
    } catch (e) { return json(res, {error: e.message}, 400); }
  }

  res.writeHead(404); res.end('Not found');
}).listen(PORT, '127.0.0.1', () => {
  console.log('Stiq Organizer running at http://localhost:' + PORT);
});
