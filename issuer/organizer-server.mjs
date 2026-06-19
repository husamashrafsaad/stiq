/**
 * Stiq Organizer Server — local web interface for community management.
 *
 * Handles:
 *   - Generating single-use invite codes (STIQ-XXXX-XXXX) that gate enrollment
 *   - Displaying the community code (QR + text) that members scan to join
 *   - Blind-signing member enrollment requests (step 2 of the 4-step flow)
 *   - Managing the moderator npub list (stored in moderators.json)
 *
 * Usage:
 *   node organizer-server.mjs [port]    # default port 7799
 *   Then open http://localhost:7799 in a browser on this machine only.
 *
 * The private key (issuer_private.pem) never leaves this machine.
 * Requires Node.js 18+ and @cloudflare/blindrsa-ts (see package.json or use
 * the client's node_modules as a fallback).
 */

import {createServer} from 'http';
import {readFileSync, writeFileSync, existsSync} from 'fs';
import {fileURLToPath, pathToFileURL} from 'url';
import {dirname, join} from 'path';
import QRCode from 'qrcode';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT = parseInt(process.argv[2] ?? '7799', 10);

// ── Config ────────────────────────────────────────────────────────────────────

const RELAY_ONION = 'ws://3uuljqeievngydytuwjxviz4wjf3pjajqpxjv722pnjtbym5jq7iayyd.onion';
const PEM_PATH = join(__dirname, 'issuer_private.pem');
const PUB_PATH = join(__dirname, 'issuer_public.b64');
const MODS_PATH = join(__dirname, 'moderators.json');
const INVITES_PATH = join(__dirname, 'invites.json');

// ── Load issuer key pair ───────────────────────────────────────────────────────

const issuerPubKeyB64 = readFileSync(PUB_PATH, 'utf8').trim();
const communityCode = `stiq:community:1;${RELAY_ONION};${issuerPubKeyB64}`;

const pemText = readFileSync(PEM_PATH, 'utf8');
const pemBody = pemText
  .replace(/-----BEGIN PRIVATE KEY-----/, '')
  .replace(/-----END PRIVATE KEY-----/, '')
  .replace(/\s+/g, '');
const privateKey = await crypto.subtle.importKey(
  'pkcs8', Buffer.from(pemBody, 'base64'),
  {name: 'RSA-PSS', hash: 'SHA-384'}, true, ['sign'],
);

// ── Load blindrsa-ts ──────────────────────────────────────────────────────────

const blindrsaPath = join(__dirname, '../client/node_modules/@cloudflare/blindrsa-ts/lib/src/index.js');
const {RSABSSA} = await import(pathToFileURL(blindrsaPath).href);
const suite = RSABSSA.SHA384.PSS.Deterministic();

// ── Moderators file ───────────────────────────────────────────────────────────

function loadMods() {
  if (!existsSync(MODS_PATH)) return [];
  try { return JSON.parse(readFileSync(MODS_PATH, 'utf8')); } catch { return []; }
}
function saveMods(list) {
  writeFileSync(MODS_PATH, JSON.stringify(list, null, 2) + '\n');
}

// ── Invite codes ──────────────────────────────────────────────────────────────
// Each invite is a single-use STIQ-XXXX-XXXX code. The organizer generates one
// per intended member. The member embeds it in their enrollment request; the
// organizer validates and marks it spent before blind-signing. A request without
// a valid, unspent invite is rejected — the blind-sign never happens.

const INVITE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // base32-ish, no O/I/0/1

function generateInviteCode() {
  const rand = (n) => {
    const bytes = new Uint8Array(n);
    crypto.getRandomValues(bytes);
    // Modulo bias is negligible: 256 % 32 === 0 (INVITE_CHARS.length is 32).
    return Array.from(bytes, b => INVITE_CHARS[b % INVITE_CHARS.length]).join('');
  };
  return `STIQ-${rand(4)}-${rand(4)}`;
}

function loadInvites() {
  if (!existsSync(INVITES_PATH)) return {};
  try { return JSON.parse(readFileSync(INVITES_PATH, 'utf8')); } catch { return {}; }
}
function saveInvites(invites) {
  writeFileSync(INVITES_PATH, JSON.stringify(invites, null, 2) + '\n');
}

function validateAndSpendInvite(code) {
  const invites = loadInvites();
  const entry = invites[code];
  if (!entry) return {ok: false, error: 'invalid invite code'};
  if (entry.used) return {ok: false, error: 'invite code already used'};
  entry.used = true;
  entry.usedAt = new Date().toISOString();
  saveInvites(invites);
  return {ok: true};
}

// ── Blind-sign ────────────────────────────────────────────────────────────────
// Request format: stiq:cred-req:1;<INVITE-CODE>;<blinded-base64>

const REQ_PREFIX = 'stiq:cred-req:1;';
const RESP_PREFIX = 'stiq:cred-resp:1;';

async function blindSign(requestCode) {
  const trimmed = requestCode.trim();
  if (!trimmed.startsWith(REQ_PREFIX)) throw new Error('Not a stiq enrollment request code.');
  const body = trimmed.slice(REQ_PREFIX.length);
  const semicolon = body.indexOf(';');
  if (semicolon === -1) throw new Error('Request code missing invite code — update the app.');
  const inviteCode = body.slice(0, semicolon);
  const blindedB64 = body.slice(semicolon + 1);

  const check = validateAndSpendInvite(inviteCode);
  if (!check.ok) throw new Error(check.error);

  const blindedMsg = Buffer.from(blindedB64, 'base64');
  const blindSig = await suite.blindSign(privateKey, blindedMsg);
  const sigB64 = Buffer.from(blindSig).toString('base64');
  const responseCode = RESP_PREFIX + sigB64;
  // Deep-link URL: scanning this QR with the phone camera opens the STIQ app at
  // the exact step where the response is needed. base64 is URL-encoded so +/= survive.
  const responseUrl = 'stiq://cred-resp?data=' + encodeURIComponent(sigB64);
  return {responseCode, responseUrl};
}

// ── HTTP server ───────────────────────────────────────────────────────────────

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);

  // ── API ──────────────────────────────────────────────────────────────────

  if (req.method === 'POST' && url.pathname === '/api/sign') {
    try {
      const body = await readBody(req);
      const {requestCode} = JSON.parse(body);
      const {responseCode, responseUrl} = await blindSign(requestCode);
      json(res, {responseCode, responseUrl});
    } catch (e) {
      json(res, {error: e.message}, 400);
    }
    return;
  }

  // ── QR code generation ─────────────────────────────────────────────────────
  // Returns an SVG QR code for any data string. Used by the UI for community codes,
  // invite codes, and response codes.
  if (req.method === 'GET' && url.pathname === '/api/qr') {
    const data = url.searchParams.get('data');
    if (!data) { res.writeHead(400); res.end('Missing data'); return; }
    try {
      const svg = await QRCode.toString(decodeURIComponent(data), {
        type: 'svg', errorCorrectionLevel: 'M', margin: 1,
      });
      res.writeHead(200, {'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store'});
      res.end(svg);
    } catch (e) {
      res.writeHead(500); res.end(e.message);
    }
    return;
  }

  // ── Serve jsQR browser bundle for webcam scanning ──────────────────────────
  if (req.method === 'GET' && url.pathname === '/jsqr.js') {
    try {
      const p = join(__dirname, 'node_modules/jsqr/dist/jsQR.js');
      res.writeHead(200, {'Content-Type': 'text/javascript', 'Cache-Control': 'max-age=3600'});
      res.end(readFileSync(p));
    } catch { res.writeHead(404); res.end(); }
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/community-code') {
    json(res, {communityCode, relayOnion: RELAY_ONION, issuerPubKey: issuerPubKeyB64});
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/invite') {
    const code = generateInviteCode();
    const invites = loadInvites();
    invites[code] = {used: false, createdAt: new Date().toISOString()};
    saveInvites(invites);
    json(res, {code});
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/invites') {
    json(res, {invites: loadInvites()});
    return;
  }

  if (req.method === 'DELETE' && url.pathname.startsWith('/api/invite/')) {
    const code = decodeURIComponent(url.pathname.slice('/api/invite/'.length));
    const invites = loadInvites();
    delete invites[code];
    saveInvites(invites);
    json(res, {invites});
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/moderators') {
    json(res, {moderators: loadMods()});
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/moderators') {
    try {
      const body = await readBody(req);
      const {npub} = JSON.parse(body);
      if (!npub?.startsWith('npub1')) {
        json(res, {error: 'Must be a valid npub1… string.'}, 400);
        return;
      }
      const mods = loadMods();
      if (!mods.includes(npub)) { mods.push(npub); saveMods(mods); }
      json(res, {moderators: mods});
    } catch (e) {
      json(res, {error: e.message}, 400);
    }
    return;
  }

  if (req.method === 'DELETE' && url.pathname.startsWith('/api/moderators/')) {
    const npub = decodeURIComponent(url.pathname.slice('/api/moderators/'.length));
    const mods = loadMods().filter(n => n !== npub);
    saveMods(mods);
    json(res, {moderators: mods});
    return;
  }

  // ── Serve UI ──────────────────────────────────────────────────────────────

  if (url.pathname === '/' || url.pathname === '/index.html') {
    res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'});
    res.end(HTML);
    return;
  }

  res.writeHead(404);
  res.end('Not found');
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Stiq Organizer running at http://localhost:${PORT}`);
  console.log(`Community code: ${communityCode.slice(0, 60)}…`);
});

// ── Helpers ───────────────────────────────────────────────────────────────────

function json(res, data, status = 200) {
  res.writeHead(status, {'Content-Type': 'application/json'});
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', chunk => { data += chunk; });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

// ── Inline HTML UI ────────────────────────────────────────────────────────────

const HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Stiq Organizer</title>
<script src="/jsqr.js"></script>
<style>
  :root {
    --bg: #0b0b0b; --surface: #111; --border: #222; --accent: #2b5fac;
    --accent-h: #3d74cc; --text: #e8e8e8; --muted: #888; --danger: #b33;
    --green: #2a6; --mono: 'Courier New', monospace;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { background: var(--bg); color: var(--text); font: 15px/1.6 system-ui, sans-serif; min-height: 100vh; }
  header { background: var(--surface); border-bottom: 1px solid var(--border); padding: 16px 32px; display: flex; align-items: center; gap: 12px; }
  header h1 { font-size: 20px; font-weight: 800; letter-spacing: -.3px; }
  header span { color: var(--muted); font-size: 13px; }
  nav { display: flex; gap: 4px; padding: 20px 32px 0; border-bottom: 1px solid var(--border); }
  nav button { background: none; border: none; color: var(--muted); font-size: 14px; padding: 10px 18px; cursor: pointer; border-bottom: 2px solid transparent; margin-bottom: -1px; transition: color .15s; }
  nav button.active { color: var(--text); border-color: var(--accent); font-weight: 600; }
  nav button:hover:not(.active) { color: var(--text); }
  main { max-width: 720px; margin: 0 auto; padding: 32px; }
  section { display: none; }
  section.active { display: block; }
  h2 { font-size: 18px; font-weight: 700; margin-bottom: 6px; }
  p.sub { color: var(--muted); font-size: 13px; margin-bottom: 24px; }
  label { display: block; font-size: 13px; color: var(--muted); margin-bottom: 6px; margin-top: 18px; }
  label:first-child { margin-top: 0; }
  textarea, input[type=text] {
    width: 100%; background: var(--surface); border: 1px solid var(--border); color: var(--text);
    border-radius: 8px; padding: 12px; font: 13px var(--mono); resize: vertical;
    outline: none; transition: border-color .15s;
  }
  textarea:focus, input[type=text]:focus { border-color: var(--accent); }
  .code-box {
    background: var(--surface); border: 1px solid var(--border); border-radius: 8px;
    padding: 14px; font: 12px/1.5 var(--mono); color: #9ecbff; word-break: break-all;
    position: relative;
  }
  .btn { display: inline-flex; align-items: center; gap: 6px; background: var(--accent); color: #fff; border: none; border-radius: 8px; padding: 10px 20px; font-size: 14px; font-weight: 600; cursor: pointer; transition: background .15s; }
  .btn:hover { background: var(--accent-h); }
  .btn:disabled { opacity: .5; cursor: default; }
  .btn-ghost { background: #1a1a1a; }
  .btn-ghost:hover { background: #222; }
  .btn-danger { background: var(--danger); }
  .btn-danger:hover { background: #cc3333; }
  .btn-sm { padding: 6px 12px; font-size: 12px; border-radius: 6px; }
  .row { display: flex; gap: 10px; align-items: flex-start; margin-top: 16px; flex-wrap: wrap; }
  .chip { display: inline-flex; align-items: center; gap: 8px; background: #1a1a1a; border: 1px solid var(--border); border-radius: 6px; padding: 8px 12px; font-size: 13px; font-family: var(--mono); }
  .chip .remove { background: none; border: none; color: var(--danger); cursor: pointer; font-size: 16px; line-height: 1; padding: 0 2px; }
  .chip .remove:hover { color: #ff4444; }
  .mod-list { display: flex; flex-direction: column; gap: 8px; margin-top: 12px; }
  .alert { border-radius: 8px; padding: 12px 16px; font-size: 13px; margin-top: 16px; }
  .alert-ok { background: #0d2e1a; border: 1px solid #1a5c35; color: #4caf80; }
  .alert-err { background: #2e0d0d; border: 1px solid #5c1a1a; color: #cf6679; }
  .alert-info { background: #0d1e2e; border: 1px solid #1a3d5c; color: #5aaad4; }
  .copy-btn { position: absolute; top: 10px; right: 10px; background: #1e2a3a; border: none; color: #9ecbff; border-radius: 5px; padding: 4px 10px; font-size: 11px; cursor: pointer; transition: background .15s; }
  .copy-btn:hover { background: #2a3d55; }
  .step-tag { display: inline-block; background: #1a2a3a; border: 1px solid #2a4a6a; color: #7ab3d4; font-size: 11px; border-radius: 4px; padding: 2px 8px; margin-bottom: 8px; }
  .divider { border: none; border-top: 1px solid var(--border); margin: 28px 0; }
  .ts-preview { background: #0a1520; border: 1px solid var(--border); border-radius: 8px; padding: 16px; font: 12px/1.6 var(--mono); color: #7ec8e3; position: relative; margin-top: 16px; }
  .badge { display: inline-block; background: var(--surface); border: 1px solid var(--border); border-radius: 20px; padding: 2px 10px; font-size: 11px; color: var(--muted); margin-left: 8px; }
  .spinner { display: inline-block; width: 14px; height: 14px; border: 2px solid #fff3; border-top-color: #fff; border-radius: 50%; animation: spin .7s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }

  /* Invite table */
  .invite-table { width: 100%; border-collapse: collapse; margin-top: 16px; font-size: 13px; }
  .invite-table th { text-align: left; color: var(--muted); font-weight: 600; padding: 6px 10px; border-bottom: 1px solid var(--border); }
  .invite-table td { padding: 10px; border-bottom: 1px solid #1a1a1a; font-family: var(--mono); }
  .invite-table tr:hover td { background: #131313; }
  .status-unused { color: #4caf80; }
  .status-used { color: var(--muted); text-decoration: line-through; }
  .big-code { font-size: 22px; font-weight: 700; letter-spacing: 3px; color: #e8f54e; font-family: var(--mono); padding: 20px; background: #0f1a00; border: 1px solid #3a5a00; border-radius: 10px; text-align: center; margin-top: 16px; position: relative; }
</style>
</head>
<body>

<header>
  <h1>Stiq Organizer</h1>
  <span>Community management console — local only</span>
</header>

<nav>
  <button class="active" onclick="tab('invites')">Invites</button>
  <button onclick="tab('community')">Community Code</button>
  <button onclick="tab('sign')">Sign Member</button>
  <button onclick="tab('mods')">Moderators</button>
</nav>

<main>

<!-- ── INVITES ───────────────────────────────────────────────────────────── -->
<section id="tab-invites" class="active">
  <h2>Member Invites <span class="badge" id="invite-count">0</span></h2>
  <p class="sub">Generate a unique one-time code for each person you want to invite. They must enter it in the app before starting enrollment. Once used, it cannot be reused.</p>

  <div class="row" style="margin-top:0">
    <button class="btn" onclick="generateInvite()">+ Generate invite code</button>
  </div>

  <div id="new-invite-box" style="display:none; margin-top:16px">
    <div style="display:flex; gap:20px; flex-wrap:wrap; align-items:center">
      <div style="background:#fff; padding:8px; border-radius:8px; flex:0 0 auto">
        <img id="new-invite-qr" width="140" height="140" alt="Invite QR" style="display:block">
      </div>
      <div style="flex:1">
        <div class="big-code" id="new-invite-code" style="font-size:18px">
          <button class="copy-btn" onclick="copyNewInvite()">Copy</button>
          <span id="new-invite-text"></span>
        </div>
        <div class="alert alert-ok" style="margin-top:10px; font-size:12px">Share this code (or QR) with one person only. Single use — expires after enrollment.</div>
      </div>
    </div>
  </div>

  <div id="invite-error" class="alert alert-err" style="margin-top:12px; display:none"></div>

  <table class="invite-table" id="invite-table" style="margin-top:24px">
    <thead>
      <tr>
        <th>Code</th>
        <th>Status</th>
        <th>Created</th>
        <th></th>
      </tr>
    </thead>
    <tbody id="invite-tbody">
      <tr><td colspan="4" style="color:var(--muted); padding:20px 10px">No invites yet.</td></tr>
    </tbody>
  </table>
</section>

<!-- ── COMMUNITY CODE ────────────────────────────────────────────────────── -->
<section id="tab-community">
  <h2>Community Code</h2>
  <p class="sub">Share this QR with members. It encodes the relay address and your issuer public key — no secrets. Members also need a personal invite code (see Invites tab).</p>

  <div style="display:flex; gap:32px; flex-wrap:wrap; align-items:flex-start; margin-top:8px">
    <div style="flex:0 0 auto">
      <div id="community-qr" style="background:#fff; padding:8px; border-radius:8px; display:inline-block">
        <img id="community-qr-img" width="180" height="180" alt="Community QR" style="display:block">
      </div>
      <div class="row" style="margin-top:10px; justify-content:center">
        <button class="btn btn-ghost btn-sm" onclick="copyCode()">📋 Copy code text</button>
      </div>
    </div>
    <div style="flex:1; min-width:220px">
      <label style="margin-top:0">Full community code</label>
      <div class="code-box" id="community-code-box" style="font-size:11px; word-break:break-all">Loading…<button class="copy-btn" onclick="copyCode()">Copy</button></div>
      <label>Relay onion</label>
      <div class="code-box" style="color:#cfcfcf; font-size:11px">ws://3uuljqeievngydytuwjxviz4wjf3pjajqpxjv722pnjtbym5jq7iayyd.onion</div>
    </div>
  </div>
</section>

<!-- ── SIGN MEMBER ───────────────────────────────────────────────────────── -->
<section id="tab-sign">
  <h2>Sign Member Enrollment</h2>
  <p class="sub">
    Member opens the STIQ app → enters invite code → app shows a <strong>Request Code</strong>.<br>
    Scan it here with your webcam, or paste it below → click Sign → show the <strong>Response QR</strong> to the member to scan.
  </p>

  <!-- Webcam scanner -->
  <div style="margin-bottom:20px">
    <button class="btn btn-ghost" id="scan-btn" onclick="startScan()">📷 Scan request QR from phone screen</button>
    <button class="btn btn-ghost" id="stop-scan-btn" onclick="stopScan()" style="display:none">⏹ Stop camera</button>
    <div id="scan-box" style="display:none; margin-top:12px; position:relative">
      <video id="scan-video" autoplay muted playsinline style="width:100%; max-width:480px; border-radius:8px; background:#000"></video>
      <canvas id="scan-canvas" style="display:none"></canvas>
      <div id="scan-overlay" style="position:absolute; top:8px; left:8px; background:rgba(0,0,0,.6); color:#4caf80; font-size:12px; padding:4px 8px; border-radius:4px">Scanning…</div>
    </div>
  </div>

  <div class="step-tag">from member's phone</div>
  <label>Member's request code (paste or scan above)</label>
  <textarea id="req-input" rows="3" placeholder="stiq:cred-req:1;STIQ-XXXX-XXXX;…" spellcheck="false"></textarea>

  <div class="row">
    <button class="btn" id="sign-btn" onclick="doSign()">Sign →</button>
    <button class="btn btn-ghost" onclick="clearSign()">Clear</button>
  </div>

  <div id="sign-result" style="margin-top:24px; display:none">
    <div class="step-tag">show to member — they scan this with their phone camera</div>
    <div style="display:flex; gap:24px; flex-wrap:wrap; align-items:flex-start; margin-top:12px">
      <div style="flex:0 0 auto; text-align:center">
        <div style="background:#fff; padding:10px; border-radius:10px; display:inline-block">
          <img id="resp-qr-img" width="220" height="220" alt="Response QR" style="display:block">
        </div>
        <div style="font-size:11px; color:#4caf80; margin-top:8px">Member scans → app opens automatically</div>
      </div>
      <div style="flex:1; min-width:200px">
        <label style="margin-top:0">Response code (if manual paste needed)</label>
        <div class="code-box" style="font-size:10px; word-break:break-all; position:relative; min-height:60px">
          <span id="resp-output"></span>
          <button class="copy-btn" onclick="copyResp()">Copy</button>
        </div>
        <div class="alert alert-ok" style="margin-top:12px; font-size:12px">
          ✓ Signed. Invite code marked used. The member's identity is unknown to you — you only signed a blinded token.
        </div>
      </div>
    </div>
  </div>

  <div id="sign-error" class="alert alert-err" style="margin-top:16px; display:none"></div>
</section>

<!-- ── MODERATORS ────────────────────────────────────────────────────────── -->
<section id="tab-mods">
  <h2>Moderators <span class="badge" id="mod-count">0</span></h2>
  <p class="sub">Moderators can hide posts and ban channels. Add or remove by Nostr npub. After changing the list, update <code>client/src/moderation/moderators.ts</code> and rebuild the app.</p>

  <div class="row" style="margin-top:0">
    <input type="text" id="npub-input" placeholder="npub1…" style="flex:1; min-width:260px; height:42px; padding: 0 12px; font-size:14px; resize:none; font-family:var(--mono)">
    <button class="btn" onclick="addMod()">Add moderator</button>
  </div>
  <div id="add-error" class="alert alert-err" style="margin-top:10px; display:none"></div>

  <div class="mod-list" id="mod-list" style="margin-top:20px">
    <span style="color:var(--muted); font-size:13px">No moderators yet.</span>
  </div>

  <hr class="divider">

  <h3 style="font-size:14px; font-weight:600; margin-bottom:8px">Export for moderators.ts</h3>
  <p style="color:var(--muted); font-size:12px; margin-bottom:8px">Copy this into <code>client/src/moderation/moderators.ts</code> and rebuild the client app.</p>
  <div class="ts-preview" id="ts-preview">
    <button class="copy-btn" onclick="copyTs()">Copy</button>
    <span id="ts-content"></span>
  </div>
  <div id="mod-error" class="alert alert-err" style="margin-top:12px; display:none"></div>
</section>

</main>

<script>
let mods = [];
let communityCode = '';
let respText = '';
let newInviteCode = '';
let invites = {};

// ── Tab routing ────────────────────────────────────────────────────────────
function tab(name) {
  document.querySelectorAll('nav button').forEach(b => b.classList.remove('active'));
  document.querySelectorAll('nav button')[['invites','community','sign','mods'].indexOf(name)].classList.add('active');
  document.querySelectorAll('section').forEach(s => s.classList.remove('active'));
  document.getElementById('tab-' + name).classList.add('active');
  if (name === 'invites') loadInviteList();
}

// ── Invites ────────────────────────────────────────────────────────────────
async function generateInvite() {
  const errEl = document.getElementById('invite-error');
  errEl.style.display = 'none';
  try {
    const r = await fetch('/api/invite', {method: 'POST'});
    const d = await r.json();
    if (d.error) throw new Error(d.error);
    newInviteCode = d.code;
    document.getElementById('new-invite-text').textContent = d.code;
    document.getElementById('new-invite-qr').src = qrSrc(d.code);
    document.getElementById('new-invite-box').style.display = 'block';
    loadInviteList();
  } catch(e) {
    errEl.textContent = '✗ ' + e.message;
    errEl.style.display = 'block';
  }
}

function copyNewInvite() { navigator.clipboard.writeText(newInviteCode); }

async function loadInviteList() {
  const r = await fetch('/api/invites');
  const d = await r.json();
  invites = d.invites;
  renderInvites();
}

function renderInvites() {
  const tbody = document.getElementById('invite-tbody');
  const count = document.getElementById('invite-count');
  const entries = Object.entries(invites).sort((a,b) => b[1].createdAt.localeCompare(a[1].createdAt));
  count.textContent = entries.length;
  if (entries.length === 0) {
    tbody.innerHTML = '<tr><td colspan="4" style="color:var(--muted); padding:20px 10px">No invites yet.</td></tr>';
    return;
  }
  tbody.innerHTML = entries.map(([code, info]) => {
    const date = new Date(info.createdAt).toLocaleDateString();
    const statusClass = info.used ? 'status-used' : 'status-unused';
    const statusText = info.used ? 'Used' : 'Active';
    return \`<tr>
      <td class="\${statusClass}">\${code}</td>
      <td class="\${statusClass}">\${statusText}</td>
      <td style="color:var(--muted)">\${date}</td>
      <td><button class="btn btn-danger btn-sm" onclick="revokeInvite('\${code}')">Revoke</button></td>
    </tr>\`;
  }).join('');
}

async function revokeInvite(code) {
  await fetch('/api/invite/' + encodeURIComponent(code), {method: 'DELETE'});
  loadInviteList();
}

// ── QR helpers ──────────────────────────────────────────────────────────────
function qrSrc(data) {
  return '/api/qr?data=' + encodeURIComponent(data);
}

// ── Community code ─────────────────────────────────────────────────────────
async function loadCommunityCode() {
  const r = await fetch('/api/community-code');
  const d = await r.json();
  communityCode = d.communityCode;
  const box = document.getElementById('community-code-box');
  box.textContent = communityCode;
  box.insertAdjacentHTML('beforeend', '<button class="copy-btn" onclick="copyCode()">Copy</button>');
  document.getElementById('community-qr-img').src = qrSrc(communityCode);
}
function copyCode() { navigator.clipboard.writeText(communityCode); }

// ── Sign ────────────────────────────────────────────────────────────────────
async function doSign() {
  const btn = document.getElementById('sign-btn');
  const reqCode = document.getElementById('req-input').value.trim();
  const errEl = document.getElementById('sign-error');
  const resultEl = document.getElementById('sign-result');
  errEl.style.display = 'none';
  resultEl.style.display = 'none';
  if (!reqCode) { errEl.textContent = '✗ Paste or scan the member\'s request code first.'; errEl.style.display='block'; return; }
  btn.innerHTML = '<span class="spinner"></span> Signing…';
  btn.disabled = true;
  try {
    const r = await fetch('/api/sign', {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({requestCode: reqCode})});
    const d = await r.json();
    if (d.error) throw new Error(d.error);
    respText = d.responseCode;
    document.getElementById('resp-output').textContent = respText;
    // QR encodes the deep-link URL (stiq://cred-resp?data=…) so member can scan with camera
    document.getElementById('resp-qr-img').src = qrSrc(d.responseUrl);
    resultEl.style.display = 'block';
    stopScan();
    loadInviteList();
  } catch(e) {
    errEl.textContent = '✗ ' + e.message;
    errEl.style.display = 'block';
  } finally {
    btn.textContent = 'Sign →';
    btn.disabled = false;
  }
}
function clearSign() {
  document.getElementById('req-input').value = '';
  document.getElementById('sign-result').style.display = 'none';
  document.getElementById('sign-error').style.display = 'none';
  stopScan();
}
function copyResp() { navigator.clipboard.writeText(respText); }

// ── Webcam QR scanner ───────────────────────────────────────────────────────
let scanStream = null;
let scanRafId = null;

async function startScan() {
  const box = document.getElementById('scan-box');
  const video = document.getElementById('scan-video');
  const canvas = document.getElementById('scan-canvas');
  const overlay = document.getElementById('scan-overlay');
  try {
    scanStream = await navigator.mediaDevices.getUserMedia({video: {facingMode: 'environment'}});
    video.srcObject = scanStream;
    box.style.display = 'block';
    document.getElementById('scan-btn').style.display = 'none';
    document.getElementById('stop-scan-btn').style.display = 'inline-flex';
    overlay.textContent = 'Scanning…';

    function tick() {
      if (video.readyState === video.HAVE_ENOUGH_DATA) {
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(video, 0, 0);
        const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const code = jsQR(imageData.data, imageData.width, imageData.height, {inversionAttempts: 'dontInvert'});
        if (code && code.data.startsWith('stiq:cred-req:')) {
          document.getElementById('req-input').value = code.data;
          overlay.textContent = '✓ Scanned!';
          overlay.style.color = '#4caf80';
          setTimeout(stopScan, 800);
        }
      }
      scanRafId = requestAnimationFrame(tick);
    }
    scanRafId = requestAnimationFrame(tick);
  } catch(e) {
    document.getElementById('sign-error').textContent = '✗ Camera access denied: ' + e.message;
    document.getElementById('sign-error').style.display = 'block';
  }
}

function stopScan() {
  if (scanStream) { scanStream.getTracks().forEach(t => t.stop()); scanStream = null; }
  if (scanRafId) { cancelAnimationFrame(scanRafId); scanRafId = null; }
  document.getElementById('scan-box').style.display = 'none';
  document.getElementById('scan-btn').style.display = 'inline-flex';
  document.getElementById('stop-scan-btn').style.display = 'none';
}

// ── Moderators ─────────────────────────────────────────────────────────────
async function loadMods() {
  const r = await fetch('/api/moderators');
  const d = await r.json();
  mods = d.moderators;
  renderMods();
}

async function addMod() {
  const npub = document.getElementById('npub-input').value.trim();
  const errEl = document.getElementById('add-error');
  errEl.style.display = 'none';
  if (!npub) return;
  try {
    const r = await fetch('/api/moderators', {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({npub})});
    const d = await r.json();
    if (d.error) throw new Error(d.error);
    mods = d.moderators;
    document.getElementById('npub-input').value = '';
    renderMods();
  } catch(e) {
    errEl.textContent = '✗ ' + e.message;
    errEl.style.display = 'block';
  }
}

async function removeMod(npub) {
  const r = await fetch('/api/moderators/' + encodeURIComponent(npub), {method:'DELETE'});
  const d = await r.json();
  mods = d.moderators;
  renderMods();
}

function renderMods() {
  const list = document.getElementById('mod-list');
  const count = document.getElementById('mod-count');
  count.textContent = mods.length;
  if (mods.length === 0) {
    list.innerHTML = '<span style="color:var(--muted); font-size:13px">No moderators yet.</span>';
  } else {
    list.innerHTML = mods.map(npub =>
      \`<div class="chip">
        <span style="font-size:12px">\${npub.slice(0,12)}…\${npub.slice(-6)}</span>
        <span style="color:var(--muted); font-size:11px; font-family:monospace">\${npub}</span>
        <button class="remove" onclick="removeMod('\${npub}')" title="Remove">✕</button>
      </div>\`
    ).join('');
  }
  updateTsPreview();
}

function updateTsPreview() {
  const lines = mods.map(n => \`  '\${n}',\`).join('\\n') || '  // no moderators';
  const ts = \`export const MODERATOR_NPUBS: readonly string[] = [\\n\${lines}\\n];\`;
  document.getElementById('ts-content').textContent = ts;
}

function copyTs() {
  const el = document.getElementById('ts-content');
  navigator.clipboard.writeText(el.textContent);
}

// ── Init ───────────────────────────────────────────────────────────────────
loadCommunityCode();
loadMods();
loadInviteList();
</script>
</body>
</html>`;
