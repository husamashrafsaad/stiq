import {bytesToBase64} from '../util/base64';
import {utf8Encode} from '../util/utf8';
import type {TorManager} from '../tor';
import type {StiqHttpNative, StiqHttpNativeResponse} from '../media/torHttp';
import {extractReadable, readPage} from './readerMode';

const SAMPLE = `
<!doctype html>
<html><head>
  <title>Raw Title</title>
  <meta property="og:title" content="OG Title &amp; More">
  <meta property="og:site_name" content="Example Site">
  <meta name="description" content="A short summary.">
  <style>.x{color:red}</style>
  <script>window.track('pwned')</script>
</head><body>
  <nav>Home About</nav>
  <article>
    <h1>Heading</h1>
    <p>First paragraph with &lt;b&gt; entity.</p>
    <p>Second paragraph.</p>
    <p>Second paragraph.</p>
  </article>
  <footer>(c) 2026</footer>
</body></html>`;

describe('extractReadable', () => {
  const article = extractReadable(SAMPLE);

  it('prefers og:title and decodes entities', () => {
    expect(article.title).toBe('OG Title & More');
  });
  it('captures site name and excerpt', () => {
    expect(article.siteName).toBe('Example Site');
    expect(article.excerpt).toBe('A short summary.');
  });
  it('extracts readable paragraphs and decodes entities', () => {
    expect(article.paragraphs).toContain('First paragraph with <b> entity.');
    expect(article.paragraphs).toContain('Heading');
  });
  it('drops script/style/nav/footer content', () => {
    const joined = article.paragraphs.join(' ');
    expect(joined).not.toContain('pwned');
    expect(joined).not.toContain('color:red');
    expect(joined).not.toContain('Home About');
  });
  it('de-duplicates consecutive identical blocks', () => {
    const seconds = article.paragraphs.filter(p => p === 'Second paragraph.');
    expect(seconds).toHaveLength(1);
  });
});

describe('readPage', () => {
  const onlineManager = {
    getSocksProxy: () => ({host: '127.0.0.1', port: 9050}),
  } as unknown as TorManager;

  function native(body: string, contentType: string): StiqHttpNative {
    return {
      async request(): Promise<StiqHttpNativeResponse> {
        return {
          status: 200,
          headers: {'Content-Type': contentType},
          bodyBase64: bytesToBase64(utf8Encode(body)),
        };
      },
    };
  }

  it('parses an HTML response into an article', async () => {
    const res = await readPage(onlineManager, 'http://x.onion/p', native(SAMPLE, 'text/html; charset=utf-8'));
    expect(res.article.title).toBe('OG Title & More');
    expect(res.article.paragraphs.length).toBeGreaterThan(0);
  });

  it('presents plain text as blocks without HTML parsing', async () => {
    const res = await readPage(onlineManager, 'http://x.onion/p', native('line one\n\nline two', 'text/plain'));
    expect(res.article.paragraphs).toEqual(['line one', 'line two']);
  });
});
