import {buildPost, buildArticle} from './compose';
import {Kind} from '../nostr/events';

describe('buildPost', () => {
  it('builds a kind-1 event', () => {
    const ev = buildPost('hello', ['news']);
    expect(ev.kind).toBe(Kind.Post);
    expect(ev.content).toBe('hello');
    expect(ev.tags).toContainEqual(['t', 'news']);
  });
  it('throws on empty content', () => {
    expect(() => buildPost('  ')).toThrow('empty');
  });
});

describe('buildArticle', () => {
  it('builds a kind-30023 event with title and d-tag', () => {
    const ev = buildArticle('My Title', 'Body text', ['topic']);
    expect(ev.kind).toBe(Kind.Article);
    const titleTag = ev.tags.find(t => t[0] === 'title');
    const dTag = ev.tags.find(t => t[0] === 'd');
    expect(titleTag?.[1]).toBe('My Title');
    expect(dTag?.[1]).toBe('my-title');
    expect(ev.tags).toContainEqual(['t', 'topic']);
  });
  it('throws on empty title', () => {
    expect(() => buildArticle('  ', 'body')).toThrow('empty');
  });
  it('falls back the body to the title when content is empty', () => {
    const ev = buildArticle('Title', '  ');
    expect(ev.content).toBe('Title');
  });
});
