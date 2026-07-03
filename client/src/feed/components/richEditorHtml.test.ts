import {richEditorHtml, type RichEditorTheme} from './richEditorHtml';

const THEME: RichEditorTheme = {
  bg: '#111111',
  surface: '#1c1c1e',
  text: '#f5f5f7',
  muted: '#6c6c70',
  accent: '#4f8eec',
  border: '#2c2c2e',
  code: '#9ec6ff',
  padX: 14,
  padY: 12,
};

describe('richEditorHtml', () => {
  const html = richEditorHtml(THEME);

  it('is a single compact icon row: clipboard · B I U · Clear · H2 H3 quote (no PRE/strike/lists)', () => {
    // Inline marks + Clear.
    expect(html).toContain('data-cmd="bold"');
    expect(html).toContain('data-cmd="italic"');
    expect(html).toContain('data-cmd="underline"');
    expect(html).toContain('data-cmd="clear"');
    // Block toggles are DIRECT icon buttons now (H2 / H3 / quote) — no Body▾ dropdown, no lists.
    expect(html).toContain('data-block="h2"');
    expect(html).toContain('data-block="h3"');
    expect(html).toContain('data-block="quote"');
    expect(html).not.toContain('data-block="bullet"');
    expect(html).not.toContain('data-block="number"');
    // The old two-row / Body▾ scaffolding is gone.
    expect(html).not.toContain('id="styleBtn"');
    expect(html).not.toContain('id="clipRow"');
    expect(html).not.toContain('id="fmtRow"');
    expect(html).not.toContain('id="blockRow"');
    // Strikethrough stays absent (the dialect has no ~~); the editor never emits a PRE code block.
    expect(html).not.toContain('data-cmd="strike"');
    expect(html).not.toContain('&lt;pre&gt;');
  });

  it('the bubble FLOATS over the selection (fixed, JS-positioned) instead of pinning to the top', () => {
    // position:fixed + inline left/top set by positionBubble() = a bubble that tracks the selection.
    expect(html.replace(/\s+/g, ' ')).toContain('#bar { display: none; position: fixed;');
    expect(html).toContain('function positionBubble');
    expect(html).toContain('.sel { display: flex; }');
    // Toggle-aware block styling: tapping the current block reverts to Body (a real toggle).
    expect(html).toContain('function applyBlock');
    // Repositions as the editor scrolls so it stays glued to the selected text.
    expect(html).toContain("ed.addEventListener('scroll'");
  });

  it('keeps the selection + bubble alive across a bubble-button tap (capture/restore the range)', () => {
    // The range is snapshotted when a bubble press begins (touchstart, before the WebView can
    // collapse it) and restored before the command runs, so tapping B/I/U/H2/… never drops the text.
    expect(html).toContain('function captureHeld');
    expect(html).toContain('function restoreHeld');
    expect(html).toContain("bar.addEventListener('touchstart'");
    expect(html).toContain('restoreHeld();'); // called at the top of runCommand + applyBlock
  });

  it('carries the clipboard trio as icons and routes I/O through RN (Copy/Cut/Paste)', () => {
    expect(html).toContain('data-cmd="copy"');
    expect(html).toContain('data-cmd="cut"');
    expect(html).toContain('data-cmd="paste"');
    // Select-all was dropped from the compact bubble (not in the spec).
    expect(html).not.toContain('data-cmd="selectAll"');
    // Clipboard I/O is routed to RN (page posts a 'clip' message; RN answers paste via 'insertText').
    expect(html).toContain("type: 'clip'");
    expect(html).toContain("case 'insertText':");
  });

  it('editor padding is themeable so the composer body can align to the title gutter (no box)', () => {
    expect(richEditorHtml({...THEME, padX: 0}).replace(/\s+/g, ' ')).toContain('padding: 12px 0px');
  });

  it('keeps text selectable while the OS callout is suppressed on the editing surface', () => {
    expect(html).toContain('-webkit-touch-callout: none');
    expect(html).toContain('user-select: text');
  });

  it('clipboard hardening: chip-safe copy/cut, control-char strip, paste size clamp, at-caret collapse', () => {
    // Copy/Cut serialize the selection (so embed/voice chip tokens survive) instead of String(sel).
    expect(html).toContain('domToMarkdown(r.cloneContents())');
    // Pasted text is stripped of control chars (NUL would collide with the code-span sentinel)…
    expect(html).toContain('\\u0000-\\u0008');
    // …and clamped so a poisoned multi-MB clipboard can't freeze the JS thread.
    expect(html).toContain('slice(0, 100000)');
    // Insert-bar paste passes an at-caret flag so a leftover selection isn't overwritten.
    expect(html).toContain('atCaret');
  });

  it('auto-directions each paragraph by its first strong character (Arabic/bilingual RTL)', () => {
    // unicode-bidi: plaintext is the CSS form of firstStrongDir()'s per-paragraph rule — an Arabic
    // line right-aligns RTL while an adjacent English line stays LTR, live as typed. It is applied to
    // the editing surface AND (since unicode-bidi is not inherited) to every block it can contain.
    // Alignment verified visually in headless Chromium, which is Android's WebView engine.
    const css = html.slice(0, html.indexOf('</style>')).replace(/\s+/g, ' ');
    expect(css).toMatch(/#ed \{[^}]*unicode-bidi: plaintext; text-align: start;/);
    expect(css).toContain('#ed p, #ed div, #ed h1, #ed h2, #ed h3, #ed li, #ed blockquote { unicode-bidi: plaintext; text-align: start; }');
  });

  it('the embedded page script parses (guards the WebView editor against a syntax error)', () => {
    const m = html.match(/<script>([\s\S]*?)<\/script>/);
    expect(m).toBeTruthy();
    const body = m?.[1] ?? '';
    expect(body.length).toBeGreaterThan(0);
    // new Function only COMPILES the body — it never runs it — so this is a pure syntax check that
    // needs no DOM. An invalid template edit throws SyntaxError here instead of failing on-device.
    // eslint-disable-next-line no-new-func -- compile-only syntax check of our own static template
    expect(() => new Function(body)).not.toThrow();
  });
});
