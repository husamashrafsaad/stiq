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
import {timingSafeEqual, randomBytes} from 'crypto';
import QRCode from 'qrcode';
import {startMailbox} from './mailbox.mjs';
import {organizerIdentity, signConfig, signRoster, signLimits, signGuide, publish} from './organizer-nostr.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT = parseInt(process.argv[2] ?? '7799', 10);
// Bind host: 127.0.0.1 for local use; set STIQ_BIND=0.0.0.0 when hosting behind a reverse
// proxy / its own Tor onion (require STIQ_ORG_PASSWORD in that case — enforced below).
const BIND = process.env.STIQ_BIND || '127.0.0.1';
// NIP-13 difficulty mined on enroll responses — MUST match the relay's enroll_pow and the
// client's ENROLL_POW_DIFFICULTY.
const ENROLL_POW = parseInt(process.env.STIQ_ENROLL_POW ?? '12', 10);

const RELAY_ONION  = 'ws://3uuljqeievngydytuwjxviz4wjf3pjajqpxjv722pnjtbym5jq7iayyd.onion';
// Where organizer config (roster + limits + tag policy) is published. Defaults to the onion; set
// RELAY_WS to a directly-reachable ws (e.g. ws://127.0.0.1:3334 when co-located, or an SSH tunnel)
// so the dashboard host — which has no Tor — can reach the relay.
const RELAY_WS     = process.env.RELAY_WS || RELAY_ONION;
const PEM_PATH     = join(__dirname, 'issuer_private.pem');
const PUB_PATH     = join(__dirname, 'issuer_public.b64');
const INVITES_PATH = join(__dirname, 'invites.json');
const MODS_PATH    = join(__dirname, 'moderators.json');
const LIMITS_PATH  = join(__dirname, 'limits.json');
const TAG_POLICY_PATH = join(__dirname, 'tag_policy.json');
const GUIDE_PATH      = join(__dirname, 'guide.json');

// Default rate-limit policy (0 = unlimited). Tunable in the Limits panel.
const DEFAULT_LIMITS = {
  posts:    {daily: 20,  weekly: 100, monthly: 300},
  comments: {daily: 100, weekly: 500, monthly: 1500},
  channel:  {daily: 50,  weekly: 250, monthly: 750},
  dm_global_per_min: 60,
  exempt_moderators: true,
  allow_voice: false,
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

// ── Organizer Nostr identity (mailbox address for the automated exchange) ───────────────────
// The SAME organizer key that roots moderation (organizerIdentity above) is also the mailbox
// address members encrypt enrollment requests to, and the signer for the tag-policy config
// event. One key, three roles — derived here in the forms the mailbox needs.
const organizerSk  = organizer.sk;     // Uint8Array secret key
const organizerPub = organizer.pkHex;  // hex public key

// ── Community identity shown in the join code (so members recognize community + organizer) ──
const COMMUNITY_NAME  = process.env.STIQ_COMMUNITY_NAME  || 'stiq community';
const ORGANIZER_LABEL = process.env.STIQ_ORGANIZER_LABEL || 'organizer';

function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** The single copy-paste/QR join code that bootstraps a blank app (see client onboarding/join.ts). */
function buildJoinCode(inviteCode) {
  const policy = loadTagPolicy();
  const json = {
    v: 1,
    r: RELAY_ONION,
    cn: COMMUNITY_NAME,
    on: ORGANIZER_LABEL,
    ik: issuerPubKeyB64,
    op: organizerPub,
    i: inviteCode,
  };
  // Embed tag policy (compact keys) so new members get it from day one, before any relay sync.
  if (policy.communityTags.length > 0 || !policy.pinCommunityTags || !policy.allowMemberTags) {
    json.tp = {ct: policy.communityTags, pin: policy.pinCommunityTags, mem: policy.allowMemberTags};
  }
  return 'stiq:join:1:' + b64url(Buffer.from(JSON.stringify(json), 'utf8'));
}

// ── Invites ───────────────────────────────────────────────────────────────────

const CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function makeCode() {
  // 12 significant characters (three groups of four) — the member's "12-digit code".
  const rand = n => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => CHARS[b % 32]).join('');
  return 'STIQ-' + rand(4) + '-' + rand(4) + '-' + rand(4);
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

// ── Tag policy ────────────────────────────────────────────────────────────────

const DEFAULT_TAG_POLICY = {communityTags: [], pinCommunityTags: true, allowMemberTags: true};

function loadTagPolicy() {
  try { return existsSync(TAG_POLICY_PATH) ? JSON.parse(readFileSync(TAG_POLICY_PATH, 'utf8')) : DEFAULT_TAG_POLICY; }
  catch { return DEFAULT_TAG_POLICY; }
}
function saveTagPolicy(p) { writeFileSync(TAG_POLICY_PATH, JSON.stringify(p, null, 2) + '\n'); }

// ── Limits ────────────────────────────────────────────────────────────────────

function loadLimits() {
  try { return existsSync(LIMITS_PATH) ? JSON.parse(readFileSync(LIMITS_PATH, 'utf8')) : {...DEFAULT_LIMITS}; }
  catch { return {...DEFAULT_LIMITS}; }
}
function saveLimits(l) { writeFileSync(LIMITS_PATH, JSON.stringify(l, null, 2) + '\n'); }

// ── Community guide (kind-30023, shown atop the app's Guide & Mod-Log screen) ────
const DEFAULT_GUIDE = {title: 'Community Guide', content: ''};
function loadGuide() {
  try { return existsSync(GUIDE_PATH) ? JSON.parse(readFileSync(GUIDE_PATH, 'utf8')) : {...DEFAULT_GUIDE}; }
  catch { return {...DEFAULT_GUIDE}; }
}
function saveGuide(g) { writeFileSync(GUIDE_PATH, JSON.stringify(g, null, 2) + '\n'); }

// ── Blind sign ────────────────────────────────────────────────────────────────

/**
 * Core: validate + spend an invite, then blind-sign the blinded token bytes. Shared by the
 * manual HTTP path AND the automated Tor mailbox. Returns raw blind-signature bytes.
 */
async function signToken(inviteCode, blindedBytes) {
  const inv = loadInvites();
  if (!inv[inviteCode])     throw new Error('Invite code not found: ' + inviteCode);
  if (inv[inviteCode].used) throw new Error('Invite code already used');
  inv[inviteCode].used   = true;
  inv[inviteCode].usedAt = new Date().toISOString();
  saveInvites(inv);
  return suite.blindSign(privateKey, blindedBytes);
}

async function blindSign(requestCode) {
  const prefix = 'stiq:cred-req:1;';
  if (!requestCode.startsWith(prefix)) throw new Error('Not a valid stiq request code');
  const body = requestCode.slice(prefix.length);
  const semi = body.indexOf(';');
  if (semi === -1) throw new Error('Missing invite code in request — update the app');
  const inviteCode = body.slice(0, semi);
  const blindedB64 = body.slice(semi + 1);

  const blindSig    = await signToken(inviteCode, Buffer.from(blindedB64, 'base64'));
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

// ── Auth (for hosted deployments) ───────────────────────────────────────────────
// When STIQ_ORG_PASSWORD is set, every request needs a valid session cookie obtained via
// POST /api/login. With no password set, the server runs in LOCAL-ONLY mode (no auth) — safe
// only on 127.0.0.1. The blind-sign RSA key and organizer Nostr key live here, so when the
// dashboard is exposed (STIQ_BIND != loopback) a password is mandatory.
const ORG_PASSWORD = process.env.STIQ_ORG_PASSWORD || '';
const sessions = new Set();

function constantTimeEqual(a, b) {
  const ba = Buffer.from(a), bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}
function sessionToken(req) {
  const m = /(?:^|;\s*)stiq_org=([a-f0-9]+)/.exec(req.headers.cookie || '');
  return m ? m[1] : null;
}
function isAuthed(req) {
  if (!ORG_PASSWORD) return true; // local-only mode
  return sessions.has(sessionToken(req));
}

const LOGIN_HTML = `<!doctype html><meta charset=utf-8><title>stiq organizer — sign in</title>
<style>body{background:#0b0b0b;color:#eee;font-family:system-ui;display:grid;place-items:center;height:100vh;margin:0}
form{display:flex;gap:8px;flex-direction:column;width:280px}input,button{padding:10px;border-radius:8px;border:1px solid #333;background:#161616;color:#eee;font-size:15px}
button{background:#e8f54e;color:#000;font-weight:700;border:none;cursor:pointer}.err{color:#ff5c5c;font-size:13px;min-height:16px}</style>
<form onsubmit="go(event)"><h2>stiq organizer</h2><input id=p type=password placeholder="Password" autofocus>
<button>Sign in</button><div class=err id=e></div></form>
<script>async function go(ev){ev.preventDefault();var r=await fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:document.getElementById('p').value})});if(r.ok){location.href='/'}else{document.getElementById('e').textContent='Wrong password.'}}</script>`;

// ── Server ────────────────────────────────────────────────────────────────────

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost:' + PORT);

  // Login (the only route reachable while unauthenticated).
  if (req.method === 'POST' && url.pathname === '/api/login') {
    try {
      const {password} = JSON.parse(await readBody(req));
      if (ORG_PASSWORD && constantTimeEqual(password ?? '', ORG_PASSWORD)) {
        const token = randomBytes(32).toString('hex');
        sessions.add(token);
        res.writeHead(200, {'Set-Cookie': `stiq_org=${token}; HttpOnly; SameSite=Strict; Path=/`});
        return res.end('{"ok":true}');
      }
    } catch { /* fall through to 401 */ }
    res.writeHead(401); return res.end('{"error":"unauthorized"}');
  }

  // Gate everything else behind a session when a password is configured.
  if (!isAuthed(req)) {
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store'});
      return res.end(LOGIN_HTML);
    }
    res.writeHead(401); return res.end('{"error":"unauthorized"}');
  }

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

  // Mint an invite AND the single join code that bundles relay + issuer key + organizer
  // pubkey + invite — the one code a member copies/pastes or scans.
  if (req.method === 'POST' && url.pathname === '/api/join') {
    const code = makeCode();
    const inv  = loadInvites();
    inv[code]  = {used: false, createdAt: new Date().toISOString()};
    saveInvites(inv);
    const joinCode = buildJoinCode(code);
    return json(res, {code, joinCode, joinUrl: 'stiq://join?c=' + encodeURIComponent(joinCode)});
  }

  if (req.method === 'GET' && url.pathname === '/api/organizer') {
    return json(res, {organizerPub, communityName: COMMUNITY_NAME, organizerLabel: ORGANIZER_LABEL});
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

  // Tag policy: GET current, POST to update + sign + publish a kind-30078 stiq:tag-policy event.
  // The wire content uses compact keys {ct, pin, mem} — the same shape the client and relay read.
  if (req.method === 'GET' && url.pathname === '/api/tag-policy') {
    return json(res, loadTagPolicy());
  }
  if (req.method === 'POST' && url.pathname === '/api/tag-policy') {
    try {
      const body = JSON.parse(await readBody(req));
      const policy = {
        communityTags: (Array.isArray(body.communityTags) ? body.communityTags : [])
          .filter(t => typeof t === 'string' && /^[a-z0-9_-]+$/i.test(t))
          .map(t => t.toLowerCase()),
        pinCommunityTags: body.pinCommunityTags !== false,
        allowMemberTags: body.allowMemberTags !== false,
        maxTags: Number.isFinite(body.maxTags) && body.maxTags > 0 ? Math.floor(body.maxTags) : 0,
      };
      saveTagPolicy(policy);
      // Publish kind-30078 (d=stiq:tag-policy) so the relay enforces it and clients update live.
      const event  = signConfig('stiq:tag-policy', [], JSON.stringify({
        ct: policy.communityTags, pin: policy.pinCommunityTags, mem: policy.allowMemberTags,
        max: policy.maxTags,
      }));
      const result = await publish(event, RELAY_WS);
      return json(res, {ok: result.ok, message: result.message, event});
    } catch (e) { return json(res, {error: e.message}, 400); }
  }

  // Community guide: GET current draft, POST to save + sign + publish a kind-30023 article.
  if (req.method === 'GET' && url.pathname === '/api/guide') {
    return json(res, loadGuide());
  }
  if (req.method === 'POST' && url.pathname === '/api/guide') {
    try {
      const body = JSON.parse(await readBody(req));
      const guide = {
        title: (typeof body.title === 'string' && body.title.trim()) || 'Community Guide',
        content: typeof body.content === 'string' ? body.content : '',
      };
      saveGuide(guide);
      const event  = signGuide(guide.title, guide.content);
      const result = await publish(event, RELAY_WS);
      return json(res, {ok: result.ok, message: result.message, guide, event});
    } catch (e) { return json(res, {error: e.message}, 400); }
  }

  res.writeHead(404); res.end('Not found');
});

// Safety: refuse to expose the dashboard (non-loopback bind) without a password — the RSA
// issuer key and organizer Nostr key live in this process.
const isLoopback = BIND === '127.0.0.1' || BIND === '::1' || BIND === 'localhost';
if (!isLoopback && !ORG_PASSWORD) {
  console.error('Refusing to bind ' + BIND + ' without STIQ_ORG_PASSWORD set. Set a password to host this dashboard.');
  process.exit(1);
}

server.listen(PORT, BIND, () => {
  console.log('Stiq Organizer running at http://' + BIND + ':' + PORT + (ORG_PASSWORD ? ' (password protected)' : ' (local-only, no auth)'));
});

// Start the automated credential-exchange mailbox over Tor. Best-effort: if Tor or its deps
// aren't available it logs and stays off, leaving the dashboard + manual exchange working.
startMailbox({
  dirname: __dirname,
  // Use RELAY_WS so a Tor-less host can service the mailbox via an SSH tunnel to the relay's
  // localhost port (e.g. RELAY_WS=ws://127.0.0.1:3334). Defaults to the onion (routed via Tor).
  relayUrl: RELAY_WS,
  organizerSk,
  organizerPub,
  signToken,
  enrollPoW: ENROLL_POW,
}).catch(e => console.error('[mailbox] failed to start:', e?.message || e));
