var communityCode = '';
var mods = [];
var communityTags = [];
var TABS = ['join', 'invites', 'community', 'sign', 'mods', 'tags', 'limits', 'guide'];

function switchTab(name) {
  var btns = document.querySelectorAll('#nav button');
  var secs = document.querySelectorAll('section');
  for (var i = 0; i < btns.length; i++) btns[i].classList.remove('on');
  for (var i = 0; i < secs.length; i++) secs[i].classList.remove('on');
  btns[TABS.indexOf(name)].classList.add('on');
  document.getElementById('tab-' + name).classList.add('on');
  if (name === 'invites') loadInvites();
  if (name === 'tags') loadTagPolicy();
  if (name === 'limits') loadLimits();
  if (name === 'guide') loadGuide();
}

// ── QR ────────────────────────────────────────────────────────────────────────

function qrUrl(data) {
  return '/api/qr?data=' + encodeURIComponent(data);
}

// ── Join codes ──────────────────────────────────────────────────────────────────

async function genJoin() {
  var errEl = document.getElementById('join-err');
  errEl.style.display = 'none';
  try {
    var r = await fetch('/api/join', { method: 'POST' });
    var d = await r.json();
    if (d.error) throw new Error(d.error);
    document.getElementById('new-join-text').textContent = d.joinCode;
    // Encode the deep-link form in the QR so scanning it opens the app directly.
    document.getElementById('new-join-qr').src = qrUrl(d.joinUrl);
    document.getElementById('new-join').style.display = 'block';
    loadInvites();
  } catch (e) {
    errEl.textContent = e.message;
    errEl.style.display = 'block';
  }
}

// ── Invites ───────────────────────────────────────────────────────────────────

async function genInvite() {
  var errEl = document.getElementById('inv-err');
  errEl.style.display = 'none';
  try {
    var r = await fetch('/api/invite', { method: 'POST' });
    var d = await r.json();
    if (d.error) throw new Error(d.error);
    document.getElementById('new-inv-text').textContent = d.code;
    document.getElementById('new-inv-qr').src = qrUrl(d.code);
    document.getElementById('new-inv').style.display = 'block';
    loadInvites();
  } catch (e) {
    errEl.textContent = e.message;
    errEl.style.display = 'block';
  }
}

async function loadInvites() {
  var r = await fetch('/api/invites');
  var d = await r.json();
  var entries = Object.entries(d.invites).sort(function(a, b) {
    return b[1].createdAt < a[1].createdAt ? -1 : 1;
  });
  document.getElementById('inv-count').textContent = entries.length;
  var rows = '';
  if (entries.length === 0) {
    rows = '<tr><td colspan="4" style="color:var(--mu);padding:16px 8px">No invites yet.</td></tr>';
  } else {
    for (var i = 0; i < entries.length; i++) {
      var code = entries[i][0], info = entries[i][1];
      var cls  = info.used ? 'used' : 'live';
      var stat = info.used ? 'Used' : 'Active';
      var date = new Date(info.createdAt).toLocaleDateString();
      rows += '<tr>'
        + '<td class="' + cls + '">' + esc(code) + '</td>'
        + '<td class="' + cls + '">' + stat + '</td>'
        + '<td style="color:var(--mu)">' + date + '</td>'
        + '<td><button class="btn danger sm" onclick="revokeInvite(\'' + esc(code) + '\')">Revoke</button></td>'
        + '</tr>';
    }
  }
  document.getElementById('inv-body').innerHTML = rows;
}

async function revokeInvite(code) {
  await fetch('/api/invite/' + encodeURIComponent(code), { method: 'DELETE' });
  loadInvites();
}

// ── Community code ────────────────────────────────────────────────────────────

async function loadCommunityCode() {
  var r = await fetch('/api/community-code');
  var d = await r.json();
  communityCode = d.communityCode;
  var box = document.getElementById('comm-code-box');
  // Replace only the text node (first child), keep the Copy button
  box.firstChild.textContent = communityCode;
  document.getElementById('comm-qr').src = qrUrl(communityCode);
}

// ── Sign ──────────────────────────────────────────────────────────────────────

async function doSign() {
  var btn   = document.getElementById('sign-btn');
  var errEl = document.getElementById('sign-err');
  var resEl = document.getElementById('sign-res');
  errEl.style.display = 'none';
  resEl.style.display = 'none';
  var req = document.getElementById('req-in').value.trim();
  if (!req) {
    errEl.textContent = 'Paste or scan the member request code first.';
    errEl.style.display = 'block';
    return;
  }
  btn.innerHTML = '<span class="spin"></span> Signing…';
  btn.disabled = true;
  try {
    var r = await fetch('/api/sign', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestCode: req })
    });
    var d = await r.json();
    if (d.error) throw new Error(d.error);
    document.getElementById('resp-text').textContent = d.responseCode;
    document.getElementById('resp-qr').src = qrUrl(d.responseUrl);
    resEl.style.display = 'block';
    stopCam();
    loadInvites();
  } catch (e) {
    errEl.textContent = e.message;
    errEl.style.display = 'block';
  } finally {
    btn.textContent = 'Sign';
    btn.disabled = false;
  }
}

function clearSign() {
  document.getElementById('req-in').value = '';
  document.getElementById('sign-err').style.display = 'none';
  document.getElementById('sign-res').style.display = 'none';
  stopCam();
}

// ── Camera ────────────────────────────────────────────────────────────────────

var camStream = null, camRaf = null;

async function startCam() {
  try {
    camStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
    var video   = document.getElementById('cam-video');
    var canvas  = document.getElementById('cam-canvas');
    var overlay = document.getElementById('cam-overlay');
    video.srcObject = camStream;
    document.getElementById('cam-box').style.display  = 'block';
    document.getElementById('cam-btn').style.display  = 'none';
    document.getElementById('cam-stop').style.display = 'inline-flex';
    overlay.textContent = 'Scanning…';
    function tick() {
      if (video.readyState === video.HAVE_ENOUGH_DATA) {
        canvas.width  = video.videoWidth;
        canvas.height = video.videoHeight;
        var ctx = canvas.getContext('2d');
        ctx.drawImage(video, 0, 0);
        var img  = ctx.getImageData(0, 0, canvas.width, canvas.height);
        var code = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
        if (code && code.data.indexOf('stiq:cred-req:') === 0) {
          document.getElementById('req-in').value = code.data;
          overlay.textContent = 'Scanned!';
          setTimeout(stopCam, 700);
          return;
        }
      }
      camRaf = requestAnimationFrame(tick);
    }
    camRaf = requestAnimationFrame(tick);
  } catch (e) {
    document.getElementById('sign-err').textContent = 'Camera error: ' + e.message;
    document.getElementById('sign-err').style.display = 'block';
  }
}

function stopCam() {
  if (camStream) { camStream.getTracks().forEach(function(t) { t.stop(); }); camStream = null; }
  if (camRaf)    { cancelAnimationFrame(camRaf); camRaf = null; }
  document.getElementById('cam-box').style.display  = 'none';
  document.getElementById('cam-btn').style.display  = 'inline-flex';
  document.getElementById('cam-stop').style.display = 'none';
}

// ── Moderators ────────────────────────────────────────────────────────────────

async function loadMods() {
  var r = await fetch('/api/moderators');
  var d = await r.json();
  mods = d.moderators;
  renderMods();
}

async function addMod() {
  var npub  = document.getElementById('npub-in').value.trim();
  var errEl = document.getElementById('mod-err');
  errEl.style.display = 'none';
  if (!npub) return;
  try {
    var r = await fetch('/api/moderators', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ npub: npub })
    });
    var d = await r.json();
    if (d.error) throw new Error(d.error);
    mods = d.moderators;
    document.getElementById('npub-in').value = '';
    renderMods();
  } catch (e) {
    errEl.textContent = e.message;
    errEl.style.display = 'block';
  }
}

async function removeMod(npub) {
  var r = await fetch('/api/moderators/' + encodeURIComponent(npub), { method: 'DELETE' });
  var d = await r.json();
  mods = d.moderators;
  renderMods();
}

function renderMods() {
  document.getElementById('mod-count').textContent = mods.length;
  var list = document.getElementById('mod-list');
  if (mods.length === 0) {
    list.innerHTML = '<span style="color:var(--mu);font-size:13px">No moderators yet.</span>';
  } else {
    var html = '';
    for (var i = 0; i < mods.length; i++) {
      var n = mods[i];
      html += '<div class="chip">'
        + '<span>' + esc(n.slice(0, 12)) + '…' + esc(n.slice(-6)) + '</span>'
        + '<span style="color:var(--mu);font-size:11px">' + esc(n) + '</span>'
        + '<button onclick="removeMod(\'' + esc(n) + '\')" title="Remove">✕</button>'
        + '</div>';
    }
    list.innerHTML = html;
  }
  var lines = mods.length === 0
    ? '  // no moderators'
    : mods.map(function(n) { return "  '" + n + "',"; }).join('\n');
  document.getElementById('mod-ts-inner').textContent =
    "export const MODERATOR_NPUBS: readonly string[] = [\n" + lines + "\n];";
}

// ── Tag Policy ────────────────────────────────────────────────────────────────

async function loadTagPolicy() {
  try {
    var r = await fetch('/api/tag-policy');
    var d = await r.json();
    communityTags = d.communityTags || [];
    document.getElementById('tag-pin').checked = d.pinCommunityTags !== false;
    document.getElementById('tag-mem').checked = d.allowMemberTags !== false;
    document.getElementById('tag-max').value = (d.maxTags && d.maxTags > 0) ? d.maxTags : 0;
    renderTagChips();
  } catch (e) {
    // First load; use defaults silently.
    communityTags = [];
    renderTagChips();
  }
}

function renderTagChips() {
  var container = document.getElementById('tag-chips');
  if (communityTags.length === 0) {
    container.innerHTML = '<span style="color:var(--mu);font-size:12px">No community tags yet.</span>';
    return;
  }
  var html = '';
  for (var i = 0; i < communityTags.length; i++) {
    var t = communityTags[i];
    html += '<div class="chip" style="padding:5px 10px">'
      + '<span>#' + esc(t) + '</span>'
      + '<button onclick="removeCommunityTag(\'' + esc(t) + '\')" title="Remove">✕</button>'
      + '</div>';
  }
  container.innerHTML = html;
}

function addCommunityTag() {
  var input = document.getElementById('tag-input');
  var errEl = document.getElementById('tag-input-err');
  errEl.style.display = 'none';
  var raw = input.value.trim().replace(/^#+/, '').toLowerCase();
  if (!raw) return;
  if (!/^[a-z0-9_-]+$/.test(raw)) {
    errEl.textContent = 'Tags can only contain letters, numbers, hyphens, and underscores.';
    errEl.style.display = 'block';
    return;
  }
  if (communityTags.indexOf(raw) !== -1) {
    errEl.textContent = 'Tag already in the list.';
    errEl.style.display = 'block';
    return;
  }
  communityTags.push(raw);
  input.value = '';
  renderTagChips();
}

function removeCommunityTag(tag) {
  communityTags = communityTags.filter(function(t) { return t !== tag; });
  renderTagChips();
}

async function saveTagPolicy() {
  var okEl  = document.getElementById('tag-save-ok');
  var errEl = document.getElementById('tag-save-err');
  var spin  = document.getElementById('tag-save-spin');
  okEl.style.display = 'none';
  errEl.style.display = 'none';
  spin.style.display = 'inline-block';
  try {
    var policy = {
      communityTags: communityTags,
      pinCommunityTags: document.getElementById('tag-pin').checked,
      allowMemberTags: document.getElementById('tag-mem').checked,
      maxTags: parseInt(document.getElementById('tag-max').value, 10) || 0,
    };
    var r = await fetch('/api/tag-policy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(policy)
    });
    var d = await r.json();
    if (d.error) throw new Error(d.error);
    okEl.style.display = 'block';
  } catch (e) {
    errEl.textContent = e.message;
    errEl.style.display = 'block';
  } finally {
    spin.style.display = 'none';
  }
}

async function publishRoster() {
  var btn = document.getElementById('pub-roster-btn');
  var out = document.getElementById('roster-pub');
  btn.disabled = true; btn.innerHTML = '<span class="spin"></span> Publishing…';
  try {
    var r = await fetch('/api/moderators/publish', { method: 'POST' });
    var d = await r.json();
    out.className = d.ok ? 'ok' : 'err';
    out.textContent = (d.ok ? '✓ ' : '⚠ ') + (d.message || d.error || 'done')
      + ' — event id ' + (d.event ? d.event.id.slice(0, 12) + '…' : '?');
    out.style.display = 'block';
  } catch (e) {
    out.className = 'err'; out.textContent = e.message; out.style.display = 'block';
  } finally {
    btn.disabled = false; btn.textContent = '⇪ Publish roster to relay';
  }
}

// ── Limits ──────────────────────────────────────────────────────────────────────

var LIM_CATS = ['posts', 'comments', 'channel'];
var LIM_WINS = ['daily', 'weekly', 'monthly'];

function numOr0(v) { var n = parseInt(v, 10); return isNaN(n) || n < 0 ? 0 : n; }

async function loadLimits() {
  var r = await fetch('/api/limits');
  var d = await r.json();
  var l = d.limits || {};
  for (var i = 0; i < LIM_CATS.length; i++) {
    var c = LIM_CATS[i];
    for (var j = 0; j < LIM_WINS.length; j++) {
      var w = LIM_WINS[j];
      var el = document.getElementById('lim-' + c + '-' + w);
      if (el) el.value = (l[c] && l[c][w]) || 0;
    }
  }
  document.getElementById('lim-dm').value = l.dm_global_per_min || 0;
  document.getElementById('lim-exempt').checked = l.exempt_moderators !== false;
  document.getElementById('lim-voice').checked = l.allow_voice === true;
}

function readLimits() {
  var out = {};
  for (var i = 0; i < LIM_CATS.length; i++) {
    var c = LIM_CATS[i]; out[c] = {};
    for (var j = 0; j < LIM_WINS.length; j++) {
      var w = LIM_WINS[j];
      out[c][w] = numOr0(document.getElementById('lim-' + c + '-' + w).value);
    }
  }
  out.dm_global_per_min = numOr0(document.getElementById('lim-dm').value);
  out.exempt_moderators = document.getElementById('lim-exempt').checked;
  out.allow_voice = document.getElementById('lim-voice').checked;
  return out;
}

async function publishLimits() {
  var btn = document.getElementById('pub-limits-btn');
  var out = document.getElementById('limits-pub');
  var err = document.getElementById('limits-err');
  err.style.display = 'none';
  btn.disabled = true; btn.innerHTML = '<span class="spin"></span> Publishing…';
  try {
    var r = await fetch('/api/limits', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(readLimits())
    });
    var d = await r.json();
    if (d.error) throw new Error(d.error);
    out.className = d.ok ? 'ok' : 'err';
    out.textContent = (d.ok ? '✓ ' : '⚠ ') + (d.message || 'saved')
      + ' — event id ' + (d.event ? d.event.id.slice(0, 12) + '…' : '?');
    out.style.display = 'block';
  } catch (e) {
    err.textContent = e.message; err.style.display = 'block';
  } finally {
    btn.disabled = false; btn.innerHTML = '⇪ Save &amp; publish limits';
  }
}

// ── Community guide (kind-30023, shown atop the app's Guide & Mod-Log screen) ────

async function loadGuide() {
  var r = await fetch('/api/guide');
  var d = await r.json();
  document.getElementById('guide-title').value = d.title || 'Community Guide';
  document.getElementById('guide-body').value = d.content || '';
}

async function publishGuide() {
  var btn = document.getElementById('pub-guide-btn');
  var out = document.getElementById('guide-pub');
  var err = document.getElementById('guide-err');
  err.style.display = 'none';
  btn.disabled = true; btn.innerHTML = '<span class="spin"></span> Publishing…';
  try {
    var r = await fetch('/api/guide', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: document.getElementById('guide-title').value,
        content: document.getElementById('guide-body').value
      })
    });
    var d = await r.json();
    if (d.error) throw new Error(d.error);
    out.className = d.ok ? 'ok' : 'err';
    out.textContent = (d.ok ? '✓ ' : '⚠ ') + (d.message || 'saved')
      + ' — event id ' + (d.event ? d.event.id.slice(0, 12) + '…' : '?');
    out.style.display = 'block';
  } catch (e) {
    err.textContent = e.message; err.style.display = 'block';
  } finally {
    btn.disabled = false; btn.innerHTML = '⇪ Publish guide';
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function esc(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function copyEl(id) { copyText(document.getElementById(id).textContent); }
function copyText(t) { navigator.clipboard.writeText(t); }

// ── Init ──────────────────────────────────────────────────────────────────────

loadCommunityCode();
loadInvites();
loadLimits();
loadMods();
loadTagPolicy();
loadGuide();
