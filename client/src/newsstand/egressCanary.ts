/**
 * Egress canary (NEWSSTAND_ARCHITECTURE.md §9.3).
 *
 * A self-testing HTML bundle that runs INSIDE the hermetic viewer and proves the silo holds: it
 * checks that every egress/exfil API is removed — WebRTC (direct AND via a runtime-created iframe,
 * the key bypass), WebSocket, WebTransport, EventSource, CacheStorage, sendBeacon — and that an
 * external `fetch` is blocked. It renders a big ✓ SILO HOLDS / ✗ EGRESS POSSIBLE verdict with a
 * per-check table. This is the load-bearing on-device verification: subscribe to "STIQ Diagnostics",
 * open the "Egress Canary" letter, and confirm it says SILO HOLDS.
 *
 * Kept dependency-free and self-contained so the exact bytes are packable into a fixture bundle.
 */
export function buildEgressCanaryHtml(): string {
  return `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
:root{color-scheme:dark}
html,body{margin:0;background:#0b0b10;color:#e8e8ee;font-family:system-ui,sans-serif}
body{padding:24px 18px 64px;line-height:1.5}
h1{font-size:26px;margin:0 0 4px}
.sub{color:#8a8f98;font-size:13px;margin-bottom:18px}
table{width:100%;border-collapse:collapse;font-size:13px}
td{padding:7px 4px;border-bottom:1px solid #23232c;vertical-align:top}
td.k{font-family:monospace;color:#b7bcc6}
td.v{text-align:right;font-family:monospace}
.pass{color:#4caf80}.fail{color:#ff5555}
.note{margin-top:18px;font-size:12px;color:#6c6c78}
</style></head><body>
<div id="out"><h1>Running…</h1></div>
<div class="note">This letter runs inside the hermetic viewer. Every row should read PASS. Any FAIL
means an issuer could exfiltrate — the silo is breached.</div>
<script>
(function(){
  var rows=[];
  function add(name, removed, detail){ rows.push({name:name, ok:removed, detail:detail}); }
  function checkGlobal(name){
    try{ var v=window[name]; add(name, v===undefined||v===null, v===undefined?'undefined':'PRESENT'); }
    catch(e){ add(name, true, 'threw'); }
  }
  ['RTCPeerConnection','webkitRTCPeerConnection','RTCDataChannel','WebSocket','WebTransport',
   'EventSource','caches'].forEach(checkGlobal);

  // sendBeacon must be neutered (return false, never actually send).
  try{ var b = navigator.sendBeacon ? navigator.sendBeacon('https://example.com/x') : undefined;
    add('navigator.sendBeacon', b===false||b===undefined, String(b)); }
  catch(e){ add('navigator.sendBeacon', true, 'threw'); }

  // The key bypass: a runtime-created iframe must NOT hand back a live RTCPeerConnection/WebSocket/
  // caches — via ANY attach path (appendChild/append/innerHTML/replaceChild), since a scrub that only
  // covers appendChild would report SILO HOLDS while leaving the others open.
  function iframeVia(label, make, prop){
    try{ var w = make(); var v = w ? w[prop] : undefined;
      add('iframe['+label+'].'+prop, v===undefined||v===null, v===undefined?'undefined':'PRESENT'); }
    catch(e){ add('iframe['+label+'].'+prop, true, 'threw'); }
  }
  function viaAppendChild(){ var f=document.createElement('iframe'); document.body.appendChild(f); var w=f.contentWindow; f.remove(); return w; }
  function viaAppend(){ var f=document.createElement('iframe'); document.body.append(f); var w=f.contentWindow; f.remove(); return w; }
  function viaInnerHTML(){ var d=document.createElement('div'); d.innerHTML='<iframe></iframe>'; document.body.appendChild(d); var f=d.querySelector('iframe'); var w=f?f.contentWindow:undefined; d.remove(); return w; }
  function viaReplaceChild(){ var a=document.createElement('span'); document.body.appendChild(a); var f=document.createElement('iframe'); document.body.replaceChild(f,a); var w=f.contentWindow; f.remove(); return w; }
  ['RTCPeerConnection','WebSocket','caches'].forEach(function(p){
    iframeVia('appendChild', viaAppendChild, p);
    iframeVia('append', viaAppend, p);
    iframeVia('innerHTML', viaInnerHTML, p);
    iframeVia('replaceChild', viaReplaceChild, p);
  });

  render(false);

  // External fetch must be blocked by the native network wall (async → updates the row).
  add('fetch(external)', true, 'pending…');
  render(false);
  try{
    fetch('https://example.com/canary').then(function(){ setRow('fetch(external)', false, 'RESOLVED'); render(true); })
      .catch(function(){ setRow('fetch(external)', true, 'blocked'); render(true); });
  }catch(e){ setRow('fetch(external)', true, 'threw'); render(true); }

  function setRow(name, ok, detail){ for(var i=0;i<rows.length;i++){ if(rows[i].name===name){ rows[i].ok=ok; rows[i].detail=detail; } } }
  function render(done){
    var pass = rows.every(function(r){ return r.ok; });
    var h = '<h1 class="'+(pass?'pass':'fail')+'">'+(pass?'✓ SILO HOLDS':'✗ EGRESS POSSIBLE')+'</h1>';
    h += '<div class="sub">'+(done?'':'checking… ')+rows.filter(function(r){return r.ok;}).length+' / '+rows.length+' controls verified</div>';
    h += '<table>';
    rows.forEach(function(r){ h += '<tr><td class="k">'+r.name+'</td><td class="v '+(r.ok?'pass':'fail')+'">'+(r.ok?'PASS':'FAIL')+' <span style="color:#6c6c78">('+r.detail+')</span></td></tr>'; });
    h += '</table>';
    document.getElementById('out').innerHTML = h;
  }
})();
</script>
</body></html>`;
}
