/**
 * Reader-mode (PLAN.md §3.2) — the default, safest way to open a link.
 *
 * Instead of rendering a live page (which would fire off a dozen subresource requests, each
 * carrying the user's IP, and expose a JS/fingerprint surface), we fetch the HTML ONCE over
 * Tor and extract just the readable text + title. No images, scripts, iframes, or styles are
 * loaded; nothing else touches the network. The same code path works identically on iOS,
 * where a live WebView can't be SOCKS-proxied at all.
 */
import {parse} from 'node-html-parser';
import type {TorManager} from '../tor';
import {torFetchText, type StiqHttpNative} from '../media/torHttp';

export interface ReadableArticle {
  title?: string;
  siteName?: string;
  excerpt?: string;
  /** Readable blocks (paragraphs/headings/list items) for rendering. */
  paragraphs: string[];
}

const MAX_PARAGRAPHS = 300;
const MAX_PARAGRAPH_CHARS = 4000;

function normalizeWs(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

/** Extract a readable article from an HTML string. Pure and dependency-only (no network). */
export function extractReadable(html: string): ReadableArticle {
  const root = parse(html);
  root
    .querySelectorAll('script,style,noscript,iframe,svg,canvas,template,nav,footer,header,aside,form')
    .forEach(n => n.remove());

  const metaContent = (selector: string): string | undefined => {
    const v = root.querySelector(selector)?.getAttribute('content');
    const t = v ? normalizeWs(decodeEntities(v)) : '';
    return t || undefined;
  };

  const titleTag = root.querySelector('title')?.text;
  const title =
    metaContent('meta[property="og:title"]') ??
    (titleTag ? normalizeWs(decodeEntities(titleTag)) : undefined);
  const siteName = metaContent('meta[property="og:site_name"]');
  const excerpt =
    metaContent('meta[name="description"]') ?? metaContent('meta[property="og:description"]');

  const container =
    root.querySelector('article') ??
    root.querySelector('main') ??
    root.querySelector('body') ??
    root;

  const paragraphs: string[] = [];
  let prev = '';
  for (const el of container.querySelectorAll('p,h1,h2,h3,h4,li,blockquote,pre')) {
    const t = normalizeWs(decodeEntities(el.text)).slice(0, MAX_PARAGRAPH_CHARS);
    if (t.length < 2 || t === prev) {
      continue; // skip empties and consecutive duplicates
    }
    prev = t;
    paragraphs.push(t);
    if (paragraphs.length >= MAX_PARAGRAPHS) {
      break;
    }
  }

  return {title, siteName, excerpt, paragraphs};
}

export interface ReadResult {
  article: ReadableArticle;
  /** Final URL after redirects (the true destination, for the nav bar). */
  finalUrl: string;
  contentType: string;
}

/** Fetch a URL over Tor and return its reader-mode article. */
export async function readPage(
  manager: TorManager,
  url: string,
  native?: StiqHttpNative,
): Promise<ReadResult> {
  const {text, response} = await torFetchText(manager, {url}, native);
  const isHtml = response.contentType === '' || response.contentType.startsWith('text/html');
  if (!isHtml) {
    // Non-HTML (e.g. text/plain) — present the raw text split into blocks.
    const paragraphs = text
      .split(/\n{2,}/)
      .map(normalizeWs)
      .filter(p => p.length > 0)
      .slice(0, MAX_PARAGRAPHS);
    return {article: {paragraphs}, finalUrl: response.url, contentType: response.contentType};
  }
  return {article: extractReadable(text), finalUrl: response.url, contentType: response.contentType};
}
