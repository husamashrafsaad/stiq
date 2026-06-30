import {
  DEFAULT_POST_RULES,
  encodePostRules,
  parsePostRules,
  parsePostRulesEvent,
  evaluatePost,
  wordCount,
  violationMessage,
  type PostRules,
} from './postRules';

describe('postRules parse/encode', () => {
  it('round-trips through the compact wire format', () => {
    const rules: PostRules = {
      note: {min: 5, max: 200, labelRequired: false},
      article: {min: 50, max: 1000, labelRequired: true},
    };
    expect(parsePostRules(encodePostRules(rules))).toEqual(rules);
  });

  it('falls back to defaults for missing fields', () => {
    expect(parsePostRules({})).toEqual(DEFAULT_POST_RULES);
    expect(parsePostRules({note: {}})).toEqual(DEFAULT_POST_RULES);
  });

  it('returns null for non-objects', () => {
    expect(parsePostRules(null)).toBeNull();
    expect(parsePostRules(42)).toBeNull();
  });

  it('parsePostRulesEvent returns null on malformed JSON', () => {
    expect(parsePostRulesEvent('{not json')).toBeNull();
  });

  it('ignores negative / non-finite numbers', () => {
    const r = parsePostRules({note: {mn: -5, mx: Infinity}});
    expect(r?.note.min).toBe(DEFAULT_POST_RULES.note.min);
    expect(r?.note.max).toBe(DEFAULT_POST_RULES.note.max);
  });
});

describe('wordCount', () => {
  it('counts whitespace-delimited words', () => {
    expect(wordCount('one two   three\nfour')).toBe(4);
  });
  it('is zero for empty / whitespace', () => {
    expect(wordCount('   ')).toBe(0);
  });
});

describe('evaluatePost', () => {
  const rules: PostRules = {
    note: {min: 3, max: 10, labelRequired: false},
    article: {min: 2, max: 4, labelRequired: true},
  };

  it('measures notes in characters', () => {
    expect(evaluatePost({kind: 'note', body: 'hi'}, rules)).toEqual(['too-short']);
    expect(evaluatePost({kind: 'note', body: 'this is way too long'}, rules)).toEqual(['too-long']);
    expect(evaluatePost({kind: 'note', body: 'okay'}, rules)).toEqual([]);
  });

  it('measures articles in words and enforces a required label', () => {
    expect(evaluatePost({kind: 'article', body: 'one'}, rules)).toEqual(
      expect.arrayContaining(['too-short', 'label-required']),
    );
    expect(evaluatePost({kind: 'article', body: 'a b c', label: 'insight'}, rules)).toEqual([]);
    expect(
      evaluatePost({kind: 'article', body: 'a b c d e f', label: 'insight'}, rules),
    ).toEqual(['too-long']);
  });

  it('treats max/min of 0 as unbounded', () => {
    const open: PostRules = {
      note: {min: 0, max: 0, labelRequired: false},
      article: {min: 0, max: 0, labelRequired: false},
    };
    expect(evaluatePost({kind: 'note', body: ''}, open)).toEqual([]);
  });

  it('produces readable violation messages', () => {
    expect(violationMessage('too-long', 'note', rules)).toContain('characters');
    expect(violationMessage('too-short', 'article', rules)).toContain('words');
    expect(violationMessage('label-required', 'article', rules)).toContain('label');
  });
});
