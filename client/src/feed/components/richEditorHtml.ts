/**
 * richEditorHtml — a self-contained WYSIWYG editor as a single HTML document, loaded into a
 * react-native-webview via `source={{ html }}`. No external resources (no remote CSS/fonts/JS):
 * everything is inline, so it runs fully offline inside a sandboxed WebView with no network.
 *
 * The editor speaks the app's shared Markdown dialect (see RichText.tsx): it SERIALIZES the
 * contenteditable DOM down to that markdown (`domToMarkdown`) and PARSES markdown back into a
 * safe element set (`markdownToHtml`) when RN pushes a value in. nostr: embeds and inline-voice
 * tokens are shown as atomic, non-editable "chips" that round-trip to their exact data-token.
 *
 * SECURITY: markdown → HTML always HTML-escapes text before insertion, so a malicious body can
 * never inject markup or script into the editor's DOM. The editor only ever emits the supported
 * element set; it never sets innerHTML from raw untrusted strings.
 *
 * Bridge protocol (window.ReactNativeWebView.postMessage(JSON.stringify(...))):
 *   → RN: {type:'ready'} | {type:'change', md} | {type:'height', px} | {type:'linkRequest'}
 *         | {type:'clip', op:'copy'|'cut'|'paste', text?}   (copy/cut carry the plain-text selection;
 *                                                            paste asks RN to read the OS clipboard)
 *   ← RN: {type:'setMarkdown', md} | {type:'cmd', name} | {type:'insertToken', token}
 *         | {type:'insertLink', text, url} | {type:'insertText', text} | {type:'focus'}
 *
 * Clipboard: the OS selection menu is suppressed (menuItems=[] native prop + -webkit-touch-callout
 * on #ed); our bubble owns Copy/Cut/Paste. To dodge the WebView's blocked execCommand('paste') and
 * clipboard-permission restrictions, ALL clipboard I/O is routed through RN's native clipboard: the
 * page posts the selection for copy/cut and requests a paste, which RN fulfils via insertText.
 */

export interface RichEditorTheme {
  bg: string;
  surface: string;
  text: string;
  muted: string;
  accent: string;
  border: string;
  code: string;
  /** Inner padding of the writing surface (px). The composer uses padX 0 so the body text aligns
   *  with the title gutter (the design has no box around the body). */
  padX: number;
  padY: number;
}

/** JSON-escape a color/string so it can't break out of the inline CSS/JS string context. */
function safe(s: string): string {
  return JSON.stringify(String(s)).slice(1, -1);
}

/** Build the complete editor document for the given theme. */
export function richEditorHtml(theme: RichEditorTheme): string {
  const t = {
    bg: safe(theme.bg),
    surface: safe(theme.surface),
    text: safe(theme.text),
    muted: safe(theme.muted),
    accent: safe(theme.accent),
    border: safe(theme.border),
    code: safe(theme.code),
  };
  // Writing-surface padding — numeric, clamped to a safe integer (no injection risk).
  const px = Math.max(0, Math.min(64, Math.floor(Number(theme.padX))) || 0);
  const py = Math.max(0, Math.min(64, Math.floor(Number(theme.padY))) || 0);

  // The page script is a single template; the dialect logic (domToMarkdown / markdownToHtml) is
  // the core. Kept in one string so the document is self-contained.
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no" />
<style>
  * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
  html, body { margin: 0; padding: 0; height: 100%; background: ${t.bg}; }
  body {
    color: ${t.text};
    font: 16px/1.45 -apple-system, system-ui, Roboto, "Segoe UI", sans-serif;
    display: flex; flex-direction: column; height: 100%;
    -webkit-text-size-adjust: 100%;
  }
  /* The selection bubble is the ONLY formatting surface — HIDDEN by default, revealed only while
     text is selected (see selectionchange below). It's a fixed overlay pinned to the TOP edge —
     deliberately far from the selection (which sits mid-text) so the OS's copy/paste bubble never
     covers it. Two rows: a clipboard row (Copy · Cut · Paste · Select all) that replaces the OS
     menu, and a formatting row (Body▾ · B I U · </> · 🔗 · T✕ Clear). No PRE, no strikethrough. */
  #bar {
    display: none; flex-direction: column; align-items: stretch; gap: 5px;
    padding: 7px 8px; background: ${t.surface};
    border-bottom: 1px solid ${t.border};
    position: fixed; top: 0; left: 0; right: 0; z-index: 5;
    box-shadow: 0 2px 10px rgba(0,0,0,0.4);
  }
  #bar.sel { display: flex; }
  #clipRow, #fmtRow { display: flex; align-items: center; flex-wrap: wrap; gap: 4px; }
  #bar button {
    min-width: 32px; height: 30px; padding: 0 8px;
    border: 1px solid ${t.border}; border-radius: 8px;
    background: ${t.bg}; color: ${t.text};
    font-size: 14px; font-weight: 600; line-height: 1;
    display: inline-flex; align-items: center; justify-content: center;
    cursor: pointer; user-select: none; -webkit-user-select: none;
  }
  #bar button:active { background: ${t.surface}; border-color: ${t.accent}; }
  /* Active inline mark / current block chip reflects the selection's state. */
  #bar button.on { background: ${t.accent}; border-color: ${t.accent}; color: #fff; }
  #bar button.it { font-style: italic; }
  #bar button.un { text-decoration: underline; }
  #bar .sep { width: 1px; height: 20px; background: ${t.border}; margin: 0 2px; }
  #styleBtn { min-width: auto; padding: 0 10px; }
  /* Clear = a labelled reset chip, muted by default, accent on press (never red — it's a reset). */
  #clearBtn { margin-left: auto; padding: 0 10px; font-size: 12.5px; color: ${t.muted}; }
  #clearBtn:active { color: ${t.accent}; border-color: ${t.accent}; background: ${t.bg}; }
  /* Block-style row, revealed by Body▾: Body · H2 · H3 · ❝ · • · 1. */
  #blockRow { display: none; gap: 4px; }
  #bar.blocks-open #blockRow { display: flex; flex-wrap: wrap; }
  #ed {
    flex: 1 1 auto; overflow-y: auto; padding: ${py}px ${px}px;
    outline: none; -webkit-user-select: text; user-select: text;
    /* Keep text SELECTABLE but kill the OS long-press callout (iOS) — our bubble replaces it.
       The native selection ActionMode (Android) is suppressed natively via the WebView's empty
       menuItems prop (see RichEditor.tsx); this handles the iOS callout + link long-press. */
    -webkit-touch-callout: none;
    word-wrap: break-word; overflow-wrap: break-word;
  }
  #ed:empty::before {
    content: attr(data-ph); color: ${t.muted}; pointer-events: none;
  }
  #ed h1 { font-size: 1.5em; font-weight: 700; margin: 0.4em 0 0.3em; }
  #ed h2 { font-size: 1.25em; font-weight: 700; margin: 0.4em 0 0.3em; }
  #ed h3 { font-size: 1.08em; font-weight: 600; margin: 0.4em 0 0.3em; }
  #ed p { margin: 0 0 0.6em; }
  #ed ul, #ed ol { margin: 0 0 0.6em; padding-left: 1.4em; }
  #ed li { margin: 0.1em 0; }
  #ed blockquote {
    margin: 0 0 0.6em; padding: 2px 0 2px 12px;
    border-left: 3px solid ${t.accent}; color: ${t.muted};
  }
  #ed hr {
    border: none; border-top: 1px solid ${t.border};
    margin: 0.8em 0;
  }
  #ed a { color: ${t.accent}; text-decoration: underline; }
  #ed code {
    font-family: ui-monospace, Menlo, Consolas, monospace;
    font-size: 0.92em; color: ${t.code};
    background: ${t.surface}; border-radius: 4px; padding: 1px 4px;
  }
  #ed .chip {
    display: inline-block; vertical-align: baseline;
    margin: 0 2px; padding: 1px 8px;
    border: 1px solid ${t.border}; border-radius: 999px;
    background: ${t.surface}; color: ${t.muted};
    font-size: 0.85em; white-space: nowrap; user-select: none;
    -webkit-user-select: none; cursor: default;
  }
</style>
</head>
<body>
  <div id="bar">
    <div id="clipRow">
      <button data-cmd="copy" title="Copy">Copy</button>
      <button data-cmd="cut" title="Cut">Cut</button>
      <button data-cmd="paste" title="Paste">Paste</button>
      <button data-cmd="selectAll" title="Select all">Select all</button>
    </div>
    <div id="fmtRow">
      <button id="styleBtn" data-role="style" title="Text style">Body &#9662;</button>
      <span class="sep"></span>
      <button data-cmd="bold" title="Bold"><b>B</b></button>
      <button data-cmd="italic" class="it" title="Italic">I</button>
      <button data-cmd="underline" class="un" title="Underline">U</button>
      <button data-cmd="code" title="Inline code">&lt;/&gt;</button>
      <button data-cmd="link" title="Link">&#128279;</button>
      <button id="clearBtn" data-cmd="clear" title="Remove formatting">T&#10005; Clear</button>
    </div>
    <div id="blockRow">
      <button data-block="paragraph" title="Body">Body</button>
      <button data-block="h2" title="Heading 2">H2</button>
      <button data-block="h3" title="Heading 3">H3</button>
      <button data-block="quote" title="Quote">&#10078;</button>
      <button data-block="bullet" title="Bullet list">&bull;</button>
      <button data-block="number" title="Numbered list">1.</button>
    </div>
  </div>
  <div id="ed" contenteditable="true" data-ph=""></div>
<script>
(function () {
  "use strict";
  var ed = document.getElementById('ed');
  var bar = document.getElementById('bar');
  var applying = false;       // true while setMarkdown is rewriting the DOM (suppress 'change')
  var lastMd = null;          // last markdown we emitted, to avoid echo loops
  var changeTimer = 0;

  // ── messaging ──────────────────────────────────────────────────────────────
  function post(obj) {
    try {
      if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
        window.ReactNativeWebView.postMessage(JSON.stringify(obj));
      }
    } catch (e) {}
  }
  function reportHeight() {
    var px = Math.max(ed.scrollHeight, document.body.scrollHeight) | 0;
    post({ type: 'height', px: px });
  }
  function emitChange() {
    if (applying) return;
    var md = domToMarkdown(ed);
    if (md === lastMd) return;
    lastMd = md;
    post({ type: 'change', md: md });
  }
  function scheduleChange() {
    if (applying) return;
    if (changeTimer) clearTimeout(changeTimer);
    changeTimer = setTimeout(function () {
      changeTimer = 0; emitChange(); reportHeight();
    }, 120);
  }
  // Force an immediate serialization and report it back tagged as 'flushed'. RN calls this the moment
  // the user taps Send/Publish so the final keystrokes aren't lost to the 120ms change debounce.
  // Always responds (even when unchanged) so the host has a definite value to publish against.
  function flushNow() {
    if (changeTimer) { clearTimeout(changeTimer); changeTimer = 0; }
    var md = domToMarkdown(ed);
    lastMd = md;
    post({ type: 'flushed', md: md });
  }

  // ── html escaping (used by markdownToHtml; user content is NEVER trusted) ───
  function esc(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // ── chips (nostr embeds + inline voice) ────────────────────────────────────
  // Unanchored forms — used for scanning tokens WITHIN a line (chipLabel / the TOKEN splitter).
  var EMBED_RE = /nostr:(?:nevent1|note1|naddr1)[a-z0-9]+/;
  var VOICE_RE = /\\[\\[voice:[^\\]]+\\]\\]/;
  // Anchored forms — used to VALIDATE a host-supplied token: it must be exactly one clean token
  // with no surrounding markup, whitespace, or trailing junk. Rejects e.g.
  // "x<script>[[voice:audio/mp4;1;AAAA]]" or " nostr:note1abc " or "nostr:note1abc<b>".
  var EMBED_ANCHOR = /^nostr:(?:nevent1|note1|naddr1)[a-z0-9]+$/;
  var VOICE_ANCHOR = /^\\[\\[voice:[^\\]]+\\]\\]$/;
  function isChipToken(tok) {
    return EMBED_ANCHOR.test(tok) || VOICE_ANCHOR.test(tok);
  }
  function chipLabel(tok) {
    if (VOICE_RE.test(tok)) return '\\uD83C\\uDF99 Voice clip';
    return '\\uD83D\\uDD17 Referenced post';
  }
  // Build a chip element WITHOUT innerHTML (token stored as a data attribute, label as text).
  function chipEl(tok) {
    var span = document.createElement('span');
    span.className = 'chip';
    span.setAttribute('contenteditable', 'false');
    span.setAttribute('data-token', tok);
    span.textContent = chipLabel(tok);
    return span;
  }

  // ── inline serialization: a run of inline nodes → markdown ─────────────────
  function inlineToMd(node) {
    var out = '';
    for (var i = 0; i < node.childNodes.length; i++) {
      out += nodeInline(node.childNodes[i]);
    }
    return out;
  }
  function wrapMarks(el, inner) {
    // Read computed-ish style from the element + ancestors that execCommand produced.
    var tag = el.tagName;
    if (tag === 'BR') return '\\n';
    if (tag === 'CODE') return '\`' + inner + '\`';
    if (tag === 'A') {
      var href = el.getAttribute('href') || '';
      return '[' + inner + '](' + href + ')';
    }
    var s = '';
    var e = '';
    var bold = tag === 'B' || tag === 'STRONG' || el.style.fontWeight === 'bold' || el.style.fontWeight === '700';
    var ital = tag === 'I' || tag === 'EM' || el.style.fontStyle === 'italic';
    var und = tag === 'U' || (el.style.textDecorationLine || el.style.textDecoration || '').indexOf('underline') >= 0;
    if (bold) { s = '**' + s; e = e + '**'; }
    if (ital) { s = '_' + s; e = e + '_'; }
    if (und) { s = '__' + s; e = e + '__'; }
    return s + inner + e;
  }
  function nodeInline(n) {
    if (n.nodeType === 3) return n.nodeValue || '';        // text
    if (n.nodeType !== 1) return '';                        // comment etc.
    var el = n;
    if (el.classList && el.classList.contains('chip')) {
      return el.getAttribute('data-token') || '';          // verbatim token
    }
    if (el.tagName === 'BR') return '\\n';
    var inner = inlineToMd(el);
    if (inner === '' && el.tagName !== 'A') return '';
    return wrapMarks(el, inner);
  }

  // ── block serialization ────────────────────────────────────────────────────
  var BLOCK = { P: 1, DIV: 1, H1: 1, H2: 1, H3: 1, H4: 1, H5: 1, H6: 1,
                UL: 1, OL: 1, LI: 1, BLOCKQUOTE: 1, HR: 1, PRE: 1 };
  function prefixLines(text, prefix) {
    return text.split('\\n').map(function (l) { return prefix + l; }).join('\\n');
  }
  function blockToMd(el, lines) {
    var tag = el.tagName;
    if (tag === 'HR') { lines.push('---'); return; }
    if (tag === 'UL' || tag === 'OL') {
      // Serialize the whole list as ONE tight block: items on consecutive lines with NO blank
      // line between them. (blockChildrenToMd joins blocks with a blank line, so a blank line is
      // emitted only BEFORE/AFTER the list, not between items.) This keeps md→html→md idempotent —
      // blank-separated items would otherwise be re-parsed as separate lists, each restarting at 1.
      var items = [];
      var n = 0;
      for (var i = 0; i < el.children.length; i++) {
        var li = el.children[i];
        if (li.tagName !== 'LI') { continue; }
        n++;
        var im = inlineBlockOfLi(li).trim();
        items.push((tag === 'OL' ? (n + '. ') : '- ') + im);
      }
      if (items.length) lines.push(items.join('\\n'));
      return;
    }
    if (tag === 'BLOCKQUOTE') {
      var bq = blockChildrenToMd(el).trim();
      if (bq === '') { lines.push('> '); return; }
      lines.push(prefixLines(bq, '> '));
      return;
    }
    if (tag === 'H1') { lines.push('# ' + inlineToMd(el).trim()); return; }
    if (tag === 'H2') { lines.push('## ' + inlineToMd(el).trim()); return; }
    if (tag === 'H3' || tag === 'H4' || tag === 'H5' || tag === 'H6') {
      lines.push('### ' + inlineToMd(el).trim()); return;
    }
    // P / DIV / fallthrough: if it nests block children, recurse; else emit one paragraph line.
    if (hasBlockChild(el)) {
      var nested = blockChildrenToMd(el);
      if (nested !== '') lines.push(nested);
      return;
    }
    var md = inlineToMd(el).replace(/\\u00a0/g, ' ');
    lines.push(md);
  }
  function inlineBlockOfLi(li) {
    // A list item may itself wrap inline content (and stray <br>s) — serialize inline only.
    return inlineToMd(li).replace(/\\u00a0/g, ' ');
  }
  function hasBlockChild(el) {
    for (var i = 0; i < el.children.length; i++) {
      if (BLOCK[el.children[i].tagName]) return true;
    }
    return false;
  }
  function blockChildrenToMd(root) {
    var lines = [];
    var buf = '';   // accumulates inline runs between block children
    function flush() {
      if (buf !== '') { lines.push(buf.replace(/\\u00a0/g, ' ')); buf = ''; }
    }
    for (var i = 0; i < root.childNodes.length; i++) {
      var n = root.childNodes[i];
      if (n.nodeType === 1 && BLOCK[n.tagName]) {
        flush();
        blockToMd(n, lines);
      } else {
        buf += nodeInline(n);
      }
    }
    flush();
    return lines.join('\\n\\n');
  }
  // The public serializer.
  function domToMarkdown(rootEl) {
    var md = blockChildrenToMd(rootEl);
    // Normalize: collapse 3+ blank lines, trim trailing whitespace per line + overall.
    md = md.replace(/[ \\t]+(\\n)/g, '$1').replace(/\\n{3,}/g, '\\n\\n');
    return md.replace(/^\\s+|\\s+$/g, '');
  }
  window.__domToMarkdown = domToMarkdown; // exposed for debugging / tests

  // ── markdown → safe HTML (inverse, for setMarkdown) ────────────────────────
  // Inline tokens, all from ESCAPED text so nothing can inject markup. Code spans are extracted
  // into placeholders FIRST so the bold/italic/link regexes can never reinterpret markdown that
  // lives literally inside backticks (e.g. \`a*b_c[d](e)\` must round-trip verbatim); they're
  // restored after all other inline substitution. The placeholder sentinel uses \\u0000, which can
  // never appear in escaped user text.
  function inlineMd(escaped) {
    var s = escaped;
    var codes = [];
    // 1) extract inline code \`x\` → placeholder (content kept verbatim, no further substitution)
    s = s.replace(/\`([^\`]+)\`/g, function (_m, c) {
      var idx = codes.length;
      codes.push(c);
      return '\\u0000C' + idx + '\\u0000';
    });
    // 2) links [text](url) — url restricted to http(s)/nostr-ish, escaped already
    s = s.replace(/\\[([^\\]]+)\\]\\(([^)\\s]+)\\)/g, function (_m, txt, url) {
      if (!/^(https?:|nostr:)/i.test(url.replace(/&amp;/g, '&'))) return txt;
      return '<a href="' + url + '">' + txt + '</a>';
    });
    // 3) bold **x**
    s = s.replace(/\\*\\*([^*]+)\\*\\*/g, '<b>$1</b>');
    // 4) underline __x__
    s = s.replace(/__([^_]+)__/g, '<u>$1</u>');
    // 5) italic _x_ or *x*
    s = s.replace(/(^|[^_])_([^_]+)_/g, '$1<em>$2</em>');
    s = s.replace(/(^|[^*])\\*([^*]+)\\*/g, '$1<em>$2</em>');
    // 6) restore code spans as <code> with their original (escaped) content untouched
    s = s.replace(/\\u0000C(\\d+)\\u0000/g, function (_m, idx) {
      return '<code>' + codes[+idx] + '</code>';
    });
    return s;
  }
  // Split a single line into escaped-text + chip placeholders, then style the text segments.
  function lineToHtml(line) {
    var TOKEN = /(nostr:(?:nevent1|note1|naddr1)[a-z0-9]+|\\[\\[voice:[^\\]]+\\]\\])/g;
    var out = '';
    var last = 0; var m;
    TOKEN.lastIndex = 0;
    while ((m = TOKEN.exec(line)) !== null) {
      if (m.index > last) out += inlineMd(esc(line.slice(last, m.index)));
      out += chipHtml(m[0]);
      last = m.index + m[0].length;
    }
    if (last < line.length) out += inlineMd(esc(line.slice(last)));
    return out;
  }
  // Chip as an escaped, attribute-safe span string (token escaped for the attribute context).
  function chipHtml(tok) {
    return '<span class="chip" contenteditable="false" data-token="' + esc(tok) + '">' +
           esc(chipLabel(tok)) + '</span>';
  }

  function markdownToHtml(md) {
    var text = String(md == null ? '' : md);
    var rawLines = text.replace(/\\r\\n?/g, '\\n').split('\\n');
    var html = '';
    var i = 0;
    while (i < rawLines.length) {
      var line = rawLines[i];
      var trimmed = line.replace(/\\s+$/, '');
      // divider
      if (/^---\\s*$/.test(trimmed)) { html += '<hr />'; i++; continue; }
      // heading
      var h = /^(#{1,3})\\s+(.*)$/.exec(trimmed);
      if (h) {
        var lvl = h[1].length;
        html += '<h' + lvl + '>' + lineToHtml(h[2]) + '</h' + lvl + '>';
        i++; continue;
      }
      // bullet list
      if (/^-\\s+/.test(trimmed)) {
        html += '<ul>';
        while (i < rawLines.length && /^-\\s+/.test(rawLines[i].replace(/\\s+$/, ''))) {
          html += '<li>' + lineToHtml(rawLines[i].replace(/^-\\s+/, '')) + '</li>';
          i++;
        }
        html += '</ul>'; continue;
      }
      // numbered list
      if (/^\\d+\\.\\s+/.test(trimmed)) {
        html += '<ol>';
        while (i < rawLines.length && /^\\d+\\.\\s+/.test(rawLines[i].replace(/\\s+$/, ''))) {
          html += '<li>' + lineToHtml(rawLines[i].replace(/^\\d+\\.\\s+/, '')) + '</li>';
          i++;
        }
        html += '</ol>'; continue;
      }
      // blockquote (consecutive "> " lines → one blockquote of paragraphs)
      if (/^>\\s?/.test(trimmed)) {
        html += '<blockquote>';
        var qparas = [];
        var cur = [];
        while (i < rawLines.length && /^>\\s?/.test(rawLines[i].replace(/\\s+$/, ''))) {
          var ql = rawLines[i].replace(/^>\\s?/, '');
          if (ql.trim() === '') { if (cur.length) { qparas.push(cur); cur = []; } }
          else { cur.push(ql); }
          i++;
        }
        if (cur.length) qparas.push(cur);
        if (qparas.length === 0) html += '<p><br /></p>';
        for (var q = 0; q < qparas.length; q++) {
          html += '<p>' + qparas[q].map(lineToHtml).join('<br />') + '</p>';
        }
        html += '</blockquote>'; continue;
      }
      // blank line → paragraph break (skip; runs are split below)
      if (trimmed === '') { i++; continue; }
      // a paragraph: gather consecutive non-blank, non-block lines as <br>-joined lines
      var para = [];
      while (i < rawLines.length) {
        var ln = rawLines[i].replace(/\\s+$/, '');
        if (ln === '' || /^---\\s*$/.test(ln) || /^(#{1,3})\\s+/.test(ln) ||
            /^-\\s+/.test(ln) || /^\\d+\\.\\s+/.test(ln) || /^>\\s?/.test(ln)) break;
        para.push(rawLines[i]);
        i++;
      }
      html += '<p>' + para.map(lineToHtml).join('<br />') + '</p>';
    }
    return html || '<p><br /></p>';
  }

  // ── commands ───────────────────────────────────────────────────────────────
  function focusEd() {
    ed.focus();
    // Ensure there's a selection inside the editor so execCommand targets it.
    var sel = window.getSelection();
    if (!sel.rangeCount || !ed.contains(sel.anchorNode)) {
      var r = document.createRange();
      r.selectNodeContents(ed); r.collapse(false);
      sel.removeAllRanges(); sel.addRange(r);
    }
  }
  function exec(cmd, val) {
    focusEd();
    try { document.execCommand(cmd, false, val); } catch (e) {}
  }
  // Inline code has no execCommand — wrap/unwrap the selection in <code> manually.
  function toggleCode() {
    focusEd();
    var sel = window.getSelection();
    if (!sel.rangeCount) return;
    var range = sel.getRangeAt(0);
    var anc = range.commonAncestorContainer;
    var node = anc.nodeType === 1 ? anc : anc.parentNode;
    var codeEl = null;
    while (node && node !== ed) {
      if (node.tagName === 'CODE') { codeEl = node; break; }
      node = node.parentNode;
    }
    if (codeEl) {
      // unwrap
      var parent = codeEl.parentNode;
      while (codeEl.firstChild) parent.insertBefore(codeEl.firstChild, codeEl);
      parent.removeChild(codeEl);
    } else {
      var text = range.toString();
      if (!text) {
        // insert an empty code placeholder and put caret inside it
        var empty = document.createElement('code');
        empty.appendChild(document.createTextNode('\\u200b'));
        range.insertNode(empty);
        var rr = document.createRange();
        rr.selectNodeContents(empty); rr.collapse(false);
        sel.removeAllRanges(); sel.addRange(rr);
      } else {
        var code = document.createElement('code');
        code.appendChild(document.createTextNode(text));
        range.deleteContents();
        range.insertNode(code);
        var r2 = document.createRange();
        r2.setStartAfter(code); r2.collapse(true);
        sel.removeAllRanges(); sel.addRange(r2);
      }
    }
    scheduleChange();
  }
  function runCommand(name) {
    switch (name) {
      case 'bold': exec('bold'); break;
      case 'italic': exec('italic'); break;
      case 'underline': exec('underline'); break;
      case 'code': toggleCode(); break;
      case 'paragraph': exec('formatBlock', '<p>'); break;
      case 'h1': exec('formatBlock', '<h1>'); break;
      case 'h2': exec('formatBlock', '<h2>'); break;
      case 'h3': exec('formatBlock', '<h3>'); break;
      case 'bullet': exec('insertUnorderedList'); break;
      case 'number': exec('insertOrderedList'); break;
      case 'quote': exec('formatBlock', '<blockquote>'); break;
      case 'divider': exec('insertHorizontalRule'); break;
      case 'clear': clearFormatting(); break;
      case 'link': post({ type: 'linkRequest' }); return;
      case 'selectAll': focusEd(); try { document.execCommand('selectAll'); } catch (e) {} refreshStates(); return;
      case 'copy': clip('copy'); return;
      case 'cut': clip('cut'); return;
      case 'paste': post({ type: 'clip', op: 'paste' }); return;   // RN reads the OS clipboard → insertText
      default: return;
    }
    refreshStates();
    scheduleChange();
  }

  // ── clipboard: route through RN's native clipboard (WebView execCommand('paste') is blocked and
  //    navigator.clipboard is unreliable in a data: WebView). Copy/Cut SERIALIZE the selection to
  //    markdown (via the same serializer the body uses) so inline marks AND embed/voice chip tokens
  //    survive — chips carry their nostr:/[[voice:]] token only in a data-token attribute, so a
  //    plain String(selection) would silently drop them (and Cut would then delete them for good).
  //    Cut deletes the selection locally after capturing it. ──────────────────────────────────────
  function clip(op) {
    var sel = window.getSelection();
    if (!sel || !sel.rangeCount || sel.isCollapsed) return;   // nothing selected → no-op
    var r = sel.getRangeAt(0);
    if (!ed.contains(r.commonAncestorContainer)) return;      // selection not in the editor
    // cloneContents() + domToMarkdown captures marks, block breaks, and chip tokens losslessly.
    var text = domToMarkdown(r.cloneContents());
    if (!text) text = String(sel);                            // fallback for odd fragments
    if (!text) return;
    post({ type: 'clip', op: op, text: text });
    if (op === 'cut') {
      r.deleteContents();
      sel.removeAllRanges();
      scheduleChange();
      reportHeight();
    }
  }
  // Insert plain text at the caret (or over the selection), preserving line breaks as <br>. Text
  // goes in via text nodes (never innerHTML), so pasted content can NEVER inject markup/script.
  // atCaret=true (the Insert-bar Paste, which has no selection intent) collapses a lingering
  // non-collapsed selection to its end first, so it inserts rather than overwriting it.
  function insertText(text, atCaret) {
    // Strip control chars (keep \\t and \\n) — a NUL would collide with the code-span placeholder
    // sentinel used by markdownToHtml and corrupt re-parsing; other control chars are junk. Also
    // clamp the length so a poisoned multi-megabyte OS clipboard can't freeze the JS thread.
    var raw = String(text == null ? '' : text).replace(/[\\u0000-\\u0008\\u000b\\u000c\\u000e-\\u001f]/g, '');
    if (raw.length > 100000) raw = raw.slice(0, 100000);
    focusEd();
    var sel = window.getSelection();
    var range = sel && sel.rangeCount ? sel.getRangeAt(0) : null;
    if (!range || !ed.contains(range.commonAncestorContainer)) {
      range = document.createRange();
      range.selectNodeContents(ed); range.collapse(false);
    } else if (atCaret && !range.collapsed) {
      range.collapse(false);   // don't clobber a leftover selection when pasting "at the caret"
    }
    range.deleteContents();
    var frag = document.createDocumentFragment();
    var lines = raw.replace(/\\r\\n?/g, '\\n').split('\\n');
    var lastNode = null;
    for (var i = 0; i < lines.length; i++) {
      if (i > 0) { var br = document.createElement('br'); frag.appendChild(br); lastNode = br; }
      if (lines[i] !== '') { var tn = document.createTextNode(lines[i]); frag.appendChild(tn); lastNode = tn; }
    }
    range.insertNode(frag);
    if (lastNode) {
      var after = document.createRange();
      after.setStartAfter(lastNode); after.collapse(true);
      sel.removeAllRanges(); sel.addRange(after);
    }
    scheduleChange();
    reportHeight();
  }

  // ── the block the selection currently sits in (for the Aa label + clear) ─────
  function currentBlock() {
    var sel = window.getSelection();
    if (!sel || !sel.rangeCount) return null;
    var node = sel.getRangeAt(0).startContainer;
    node = node.nodeType === 1 ? node : node.parentNode;
    while (node && node !== ed) {
      var tag = node.tagName;
      if (tag === 'UL' || tag === 'OL' || tag === 'BLOCKQUOTE' ||
          tag === 'H1' || tag === 'H2' || tag === 'H3' || tag === 'P') return node;
      node = node.parentNode;
    }
    return null;
  }

  // ── Clear (remove-formatting): strip the selection back to plain body text ───
  // list → off, block → paragraph, removeFormat, unlink, and unwrap inline <code>.
  function clearFormatting() {
    focusEd();
    var blk = currentBlock();
    if (blk) {
      if (blk.tagName === 'UL') { try { document.execCommand('insertUnorderedList'); } catch (e) {} }
      else if (blk.tagName === 'OL') { try { document.execCommand('insertOrderedList'); } catch (e) {} }
    }
    try { document.execCommand('formatBlock', false, '<p>'); } catch (e) {}
    try { document.execCommand('removeFormat'); } catch (e) {}
    try { document.execCommand('unlink'); } catch (e) {}
    // Unwrap any inline <code> intersecting the selection.
    var sel = window.getSelection();
    if (sel && sel.rangeCount) {
      var range = sel.getRangeAt(0);
      var codes = ed.querySelectorAll('code');
      for (var i = 0; i < codes.length; i++) {
        var c = codes[i];
        if (range.intersectsNode ? range.intersectsNode(c) : true) {
          var parent = c.parentNode;
          while (c.firstChild) parent.insertBefore(c.firstChild, c);
          parent.removeChild(c);
        }
      }
    }
  }

  // ── reflect active inline marks + the current block onto the bubble ──────────
  var styleBtn = null, blockRow = null;
  function markOn(cmd, on) {
    var b = bar.querySelector('button[data-cmd="' + cmd + '"]');
    if (b) { if (on) b.classList.add('on'); else b.classList.remove('on'); }
  }
  function refreshStates() {
    try {
      markOn('bold', document.queryCommandState('bold'));
      markOn('italic', document.queryCommandState('italic'));
      markOn('underline', document.queryCommandState('underline'));
    } catch (e) {}
    var blk = currentBlock();
    var tag = blk ? blk.tagName : 'P';
    var label = 'Body';
    if (tag === 'H2') label = 'H2';
    else if (tag === 'H3') label = 'H3';
    else if (tag === 'BLOCKQUOTE') label = 'Quote';
    else if (tag === 'UL' || tag === 'OL') label = 'List';
    if (styleBtn) styleBtn.innerHTML = label + ' \\u25BE';
    // highlight the matching block-row button
    if (blockRow) {
      var want = tag === 'H2' ? 'h2' : tag === 'H3' ? 'h3' : tag === 'BLOCKQUOTE' ? 'quote'
        : tag === 'UL' ? 'bullet' : tag === 'OL' ? 'number' : 'paragraph';
      var bb = blockRow.querySelectorAll('button');
      for (var i = 0; i < bb.length; i++) {
        if (bb[i].getAttribute('data-block') === want) bb[i].classList.add('on');
        else bb[i].classList.remove('on');
      }
    }
  }

  // Insert a chip (embed/voice token) at the caret.
  function insertToken(tok) {
    if (!isChipToken(tok)) return;
    focusEd();
    var sel = window.getSelection();
    var range = sel.rangeCount ? sel.getRangeAt(0) : null;
    if (!range || !ed.contains(range.commonAncestorContainer)) {
      range = document.createRange();
      range.selectNodeContents(ed); range.collapse(false);
    }
    range.deleteContents();
    var chip = chipEl(tok);
    var space = document.createTextNode('\\u00a0');
    range.insertNode(space);
    range.insertNode(chip);
    var after = document.createRange();
    after.setStartAfter(space); after.collapse(true);
    sel.removeAllRanges(); sel.addRange(after);
    scheduleChange();
  }

  // Insert a link [text](url) at the caret (from RN's link sheet).
  function insertLink(text, url) {
    if (!/^(https?:|nostr:)/i.test(String(url || ''))) return;
    focusEd();
    var sel = window.getSelection();
    var range = sel.rangeCount ? sel.getRangeAt(0) : null;
    if (!range || !ed.contains(range.commonAncestorContainer)) {
      range = document.createRange();
      range.selectNodeContents(ed); range.collapse(false);
    }
    var a = document.createElement('a');
    a.setAttribute('href', String(url));
    a.textContent = String(text || url);
    range.deleteContents();
    range.insertNode(a);
    var after = document.createRange();
    after.setStartAfter(a); after.collapse(true);
    sel.removeAllRanges(); sel.addRange(after);
    scheduleChange();
  }

  // ── apply markdown coming from RN ──────────────────────────────────────────
  function setMarkdown(md) {
    applying = true;
    try {
      // markdownToHtml only ever returns the safe element set; text is escaped within.
      ed.innerHTML = markdownToHtml(md);
    } finally {
      applying = false;
    }
    lastMd = domToMarkdown(ed); // sync echo guard to what's now shown
    reportHeight();
  }

  // ── inbound messages from RN (both window + document for Android) ───────────
  // Defensive origin/source guard: RN delivers its bridge messages by dispatching a 'message'
  // event IN-PAGE (source is this window, or null on some Android builds). Reject anything that
  // carries a foreign source (e.g. a postMessage from a parent/child frame) so only the RN bridge
  // can drive the editor. We never run with frames, but this closes the listener defensively.
  function onHostMessage(ev) {
    if (!ev) return;
    var src = ev.source;
    if (src != null && src !== window) return;       // foreign window/frame → ignore
    var data = ev.data;
    if (typeof data !== 'string') return;            // RN bridge is always a JSON string
    var msg;
    try { msg = JSON.parse(data); } catch (e) { return; }
    if (!msg || typeof msg.type !== 'string') return; // only the RN bridge {type,...} shape
    switch (msg.type) {
      case 'setMarkdown': setMarkdown(msg.md || ''); break;
      case 'cmd': runCommand(msg.name); break;
      case 'insertToken': insertToken(msg.token || ''); break;
      case 'insertLink': insertLink(msg.text, msg.url); break;
      case 'insertText': insertText(msg.text || '', !!msg.atCaret); break;
      case 'flush': flushNow(); break;
      case 'focus': focusEd(); break;
      default: break;
    }
  }
  window.addEventListener('message', onHostMessage);
  document.addEventListener('message', onHostMessage);

  // ── local UI wiring ────────────────────────────────────────────────────────
  styleBtn = document.getElementById('styleBtn');
  blockRow = document.getElementById('blockRow');
  bar.addEventListener('mousedown', function (e) {
    var b = e.target && e.target.closest ? e.target.closest('button') : null;
    if (b) e.preventDefault(); // keep the editor selection while tapping the toolbar
  });
  bar.addEventListener('click', function (e) {
    var b = e.target && e.target.closest ? e.target.closest('button') : null;
    if (!b) return;
    e.preventDefault();
    // Three button kinds: Aa▾ toggles the block-style row; a block button applies + closes it;
    // everything else is an inline/insert command.
    if (b.getAttribute('data-role') === 'style') {
      bar.classList.toggle('blocks-open');
      return;
    }
    var block = b.getAttribute('data-block');
    if (block) {
      runCommand(block);
      bar.classList.remove('blocks-open');
      return;
    }
    runCommand(b.getAttribute('data-cmd'));
  });
  ed.addEventListener('input', scheduleChange);
  ed.addEventListener('keyup', function () { reportHeight(); });
  window.addEventListener('resize', reportHeight);

  // No.7: the formatting bar is shown ONLY while a non-empty selection is active inside the editor,
  // and hidden the moment the selection collapses or focus leaves. The bar's mousedown handler above
  // preventDefaults, so tapping a format button keeps the selection (and the bar) alive.
  function updateToolbar() {
    var show = false;
    var sel = window.getSelection();
    if (sel && sel.rangeCount && !sel.isCollapsed) {
      var r = sel.getRangeAt(0);
      if (ed.contains(r.startContainer) && ed.contains(r.endContainer) &&
          String(sel).replace(/\\s/g, '').length > 0) {
        show = true;
      }
    }
    if (show) { bar.classList.add('sel'); refreshStates(); }
    else { bar.classList.remove('sel'); bar.classList.remove('blocks-open'); }
  }
  // Drive visibility purely off selectionchange: collapsing the selection (tapping elsewhere in the
  // text) hides the bar. We deliberately do NOT hide on 'blur' — on touch WebViews a format-button
  // tap can transiently blur the editor, and hiding the bar mid-tap would swallow the button press.
  document.addEventListener('selectionchange', updateToolbar);

  // ── ready ──────────────────────────────────────────────────────────────────
  lastMd = '';
  post({ type: 'ready' });
  reportHeight();
})();
</script>
</body>
</html>`;
}
