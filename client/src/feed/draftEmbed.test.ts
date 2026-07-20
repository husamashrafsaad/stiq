import {
  DRAFT_EMBED_PREFIX,
  DRAFT_EMBED_RE,
  MAX_DRAFT_BODY_LEN,
  draftBodyWouldTrim,
  encodeDraftEmbed,
  parseDraftEmbed,
} from './draftEmbed';
import type {GradientSpec} from '../media/gradient';

const AUTHOR = 'c'.repeat(64);
const GRADIENT: GradientSpec = {type: 'linear', angle: 135, stops: ['#3a4150', '#222834']};

describe('encodeDraftEmbed / parseDraftEmbed', () => {
  it('round-trips a full draft (title, body, tags, label, CW, author identity)', () => {
    const token = encodeDraftEmbed({
      title: 'My unfinished essay',
      body: 'first paragraph\n\nsecond paragraph',
      tags: ['ideas', 'draft'],
      label: 'article',
      contentWarning: 'spoilers',
      author: AUTHOR,
      authorName: 'Bob',
      authorGradient: GRADIENT,
    });
    expect(token.startsWith(DRAFT_EMBED_PREFIX)).toBe(true);

    const ref = parseDraftEmbed(token);
    expect(ref).not.toBeNull();
    expect(ref!.title).toBe('My unfinished essay');
    expect(ref!.body).toBe('first paragraph\n\nsecond paragraph');
    expect(ref!.tags).toEqual(['ideas', 'draft']);
    expect(ref!.label).toBe('article');
    expect(ref!.contentWarning).toBe('spoilers');
    expect(ref!.author).toBe(AUTHOR);
    expect(ref!.authorName).toBe('Bob');
    expect(ref!.authorGradient).toEqual(GRADIENT);
  });

  it('round-trips a minimal draft (body only)', () => {
    const ref = parseDraftEmbed(encodeDraftEmbed({body: 'just a thought'}));
    expect(ref).not.toBeNull();
    expect(ref!.body).toBe('just a thought');
    expect(ref!.title).toBeUndefined();
    expect(ref!.tags).toEqual([]);
    expect(ref!.author).toBeUndefined();
  });

  it('drops author identity fields when the author pubkey is not valid hex', () => {
    const token = encodeDraftEmbed({body: 'x', author: 'nothex', authorName: 'Nope', authorGradient: GRADIENT});
    const ref = parseDraftEmbed(token);
    expect(ref).not.toBeNull();
    expect(ref!.author).toBeUndefined();
    expect(ref!.authorName).toBeUndefined();
    expect(ref!.authorGradient).toBeUndefined();
  });

  it('caps tag count and tag length', () => {
    const tags = Array.from({length: 30}, (_, i) => `tag${i}`);
    tags.push('y'.repeat(200));
    const ref = parseDraftEmbed(encodeDraftEmbed({body: 'x', tags}));
    expect(ref!.tags.length).toBeLessThanOrEqual(12);
    for (const t of ref!.tags) expect(t.length).toBeLessThanOrEqual(40);
  });

  it('clamps a long body to the cap; draftBodyWouldTrim flags it beforehand', () => {
    const long = 'x'.repeat(MAX_DRAFT_BODY_LEN + 500);
    expect(draftBodyWouldTrim(long)).toBe(true);
    expect(draftBodyWouldTrim('short body')).toBe(false);
    const ref = parseDraftEmbed(encodeDraftEmbed({body: long}));
    expect(ref!.body.length).toBe(MAX_DRAFT_BODY_LEN);
  });

  it('DRAFT_EMBED_RE captures a whole token inside a longer body', () => {
    const token = encodeDraftEmbed({title: 'T', body: 'b'});
    const body = `read my draft ${token} thanks`;
    const matches = body.match(DRAFT_EMBED_RE);
    expect(matches).toHaveLength(1);
    expect(matches![0]).toBe(token);
    expect(parseDraftEmbed(matches![0]!)).toEqual(parseDraftEmbed(token));
  });

  it('returns null on garbage / empty / wrong-prefix input', () => {
    expect(parseDraftEmbed('not a token')).toBeNull();
    expect(parseDraftEmbed('')).toBeNull();
    expect(parseDraftEmbed(DRAFT_EMBED_PREFIX)).toBeNull();
    expect(parseDraftEmbed('stiq:msg:abc')).toBeNull();
  });

  it('never throws on adversarial input', () => {
    const adversarial = [
      'stiq:draft:',
      'stiq:draft:{}',
      'stiq:draft:====',
      DRAFT_EMBED_PREFIX + 'a'.repeat(20000),
      null as unknown as string,
      undefined as unknown as string,
    ];
    for (const input of adversarial) {
      expect(() => parseDraftEmbed(input)).not.toThrow();
    }
  });
});
