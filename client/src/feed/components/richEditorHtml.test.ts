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

  it('embeds the reworked selection bubble: Aa block toggle, Clear, no PRE/H1 buttons', () => {
    expect(html).toContain('id="styleBtn"');
    expect(html).toContain('id="clearBtn"');
    expect(html).toContain('id="blockRow"');
    expect(html).toContain('data-cmd="clear"');
    // The block-style row offers Body/H2/H3/quote/bullet/number — but never a PRE code block.
    expect(html).toContain('data-block="paragraph"');
    expect(html).not.toContain('&lt;pre&gt;');
    expect(html).not.toContain('data-cmd="divider"'); // divider dropped from the bubble
  });

  it('bubble is two clean rows (clipboard + formatting), no strikethrough', () => {
    // Row 1 = clipboard actions, Row 2 = formatting — a deliberate two-row menu, not a wrap.
    expect(html).toContain('id="clipRow"');
    expect(html).toContain('id="fmtRow"');
    // Strikethrough is intentionally absent (the app's Markdown dialect has no ~~).
    expect(html).not.toContain('data-cmd="strike"');
  });

  it('editor padding is themeable so the composer body can align to the title gutter (no box)', () => {
    expect(richEditorHtml({...THEME, padX: 0}).replace(/\s+/g, ' ')).toContain('padding: 12px 0px');
  });

  it('replaces the OS copy/paste menu: our bubble carries Copy/Cut/Paste/Select-all + callout suppressed', () => {
    expect(html).toContain('data-cmd="copy"');
    expect(html).toContain('data-cmd="cut"');
    expect(html).toContain('data-cmd="paste"');
    expect(html).toContain('data-cmd="selectAll"');
    // The iOS long-press callout is suppressed on the editing surface; text stays selectable.
    expect(html).toContain('-webkit-touch-callout: none');
    expect(html).toContain('user-select: text');
    // Clipboard I/O is routed to RN (page posts a 'clip' message; RN answers paste via 'insertText').
    expect(html).toContain("type: 'clip'");
    expect(html).toContain("case 'insertText':");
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
