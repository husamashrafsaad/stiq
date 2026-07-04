import {
  DEFAULT_LIMITS,
  countStats,
  draftStatus,
  limitsFromRules,
  measureBody,
  modeOf,
  validateDetails,
  validateWrite,
  type Limits,
} from './editorRules';
import {DEFAULT_POST_RULES, type PostRules} from './postRules';

const L: Limits = DEFAULT_LIMITS; // noteMax 280, articleMin 150, articleMax 2000 (soft)

describe('modeOf', () => {
  it('is a note when the title is empty/blank', () => {
    expect(modeOf('')).toBe('note');
    expect(modeOf('   ')).toBe('note');
  });
  it('is an article once the title has text', () => {
    expect(modeOf('Hello')).toBe('article');
  });
});

describe('countStats', () => {
  it('counts characters and words, trimming edges and normalising nbsp', () => {
    const s = countStats('  hello world  ', false);
    expect(s.chars).toBe('hello world'.length);
    expect(s.words).toBe(2);
    expect(s.empty).toBe(false);
  });
  it('is empty for blank text with no embed, non-empty when an embed is present', () => {
    expect(countStats('', false).empty).toBe(true);
    expect(countStats('   ', false).empty).toBe(true);
    expect(countStats('', true).empty).toBe(false);
  });
});

describe('validateWrite — Note (character cap, hard)', () => {
  it('empty → blocked, neutral, "Up to 280 characters"', () => {
    const v = validateWrite('note', countStats('', false), L);
    expect(v).toMatchObject({ok: false, state: 'empty', count: 0, denom: 280});
    expect(v.msg).toBe('Up to 280 characters');
  });
  it('within cap → ok, green, "{n} characters left"', () => {
    const text = 'x'.repeat(207);
    const v = validateWrite('note', countStats(text, false), L);
    expect(v).toMatchObject({ok: true, state: 'ok', count: 207, denom: 280});
    expect(v.msg).toBe('73 characters left');
  });
  it('over cap → blocked, red, offers the "add a title" escape hatch', () => {
    const text = 'x'.repeat(359);
    const v = validateWrite('note', countStats(text, false), L);
    expect(v).toMatchObject({ok: false, state: 'over', count: 359});
    expect(v.msg).toBe('79 over the 280 limit — shorten, or add a title');
  });
  it('media-only (0 chars but a picture/voice/embed) → publishable, not "empty"', () => {
    // hasEmbed=true models a body whose only content is an inline picture/voice/embed token — the
    // base64 is excluded from the char count upstream (bodyForMeasure). A caption-less picture tweet
    // must be postable, so the note is OK even with 0 prose characters.
    const v = validateWrite('note', countStats('', true), L);
    expect(v).toMatchObject({ok: true, state: 'ok', count: 0, denom: 280});
  });
});

describe('validateWrite — Article (word floor hard, ceiling soft)', () => {
  const words = (n: number): string => Array.from({length: n}, () => 'word').join(' ');
  it('empty → blocked, "150+ words to publish an article"', () => {
    const v = validateWrite('article', countStats('', false), L);
    expect(v).toMatchObject({ok: false, state: 'empty', denom: 150});
    expect(v.msg).toBe('150+ words to publish an article');
  });
  it('under floor → blocked, "{n} more words to publish an article"', () => {
    const v = validateWrite('article', countStats(words(64), false), L);
    expect(v).toMatchObject({ok: false, state: 'under', count: 64});
    expect(v.msg).toBe('86 more words to publish an article');
  });
  it('in range → ok, green, "Good length — ready for details"', () => {
    const v = validateWrite('article', countStats(words(436), false), L);
    expect(v).toMatchObject({ok: true, state: 'ok', count: 436, denom: 2000});
    expect(v.msg).toBe('Good length — ready for details');
  });
  it('over the soft ceiling → still OK (not blocked), amber "long"', () => {
    const v = validateWrite('article', countStats(words(2100), false), L);
    expect(v).toMatchObject({ok: true, state: 'long', count: 2100});
    expect(v.msg).toBe('100 over the 2000-word limit');
  });
  it('hard article ceiling (organizer-set) DOES block', () => {
    const hard: Limits = {...L, articleMax: 500, articleMaxHard: true};
    const v = validateWrite('article', countStats(words(640), false), hard);
    expect(v).toMatchObject({ok: false, state: 'over', count: 640});
    expect(v.msg).toBe('140 over the 500-word limit — shorten');
  });
});

describe('validateDetails', () => {
  it('note: only tags required; label never needed', () => {
    expect(validateDetails('note', [], null, false)).toMatchObject({ok: false, tagsOk: false, labelNeeded: false});
    expect(validateDetails('note', ['x'], null, false)).toMatchObject({ok: true, tagsOk: true});
  });
  it('article: label required when the community offers article labels', () => {
    expect(validateDetails('article', ['x'], null, true)).toMatchObject({ok: false, labelNeeded: true, labelOk: false});
    expect(validateDetails('article', ['x'], 'insight', true)).toMatchObject({ok: true, labelOk: true});
  });
  it('article: no article labels offered → label not required, tags alone gate', () => {
    expect(validateDetails('article', ['x'], null, false)).toMatchObject({ok: true, labelNeeded: false});
  });
});

describe('draftStatus — mirrors the composer rules on stored numbers', () => {
  it('d1 article, labelled, 436 wd → Ready', () => {
    expect(draftStatus('article', 0, 436, 'insight', L)).toEqual({cls: 'ok', msg: 'Ready to publish'});
  });
  it('d2 note, 104 ch → Ready', () => {
    expect(draftStatus('note', 104, 0, null, L)).toEqual({cls: 'ok', msg: 'Ready to publish'});
  });
  it('d3 article, over floor but unlabelled → Add a label to publish', () => {
    expect(draftStatus('article', 0, 210, null, L)).toEqual({cls: 'warn', msg: 'Add a label to publish'});
  });
  it('d4 note, 326 ch → 46 over the 280 limit', () => {
    expect(draftStatus('note', 326, 0, null, L)).toEqual({cls: 'warn', msg: '46 over the 280 limit'});
  });
  it('d6 article, 64 wd → 86 more words to publish', () => {
    expect(draftStatus('article', 0, 64, 'personal', L)).toEqual({cls: 'warn', msg: '86 more words to publish'});
  });
});

describe('limitsFromRules', () => {
  it('defaults fill unset (0) bounds with the design defaults; ceiling is soft', () => {
    expect(limitsFromRules(DEFAULT_POST_RULES)).toEqual({
      noteMax: 280,
      articleMin: 150,
      articleMax: 2000,
      articleMaxHard: false,
    });
  });
  it('an explicit organizer article.max becomes a hard ceiling', () => {
    const rules: PostRules = {
      note: {min: 0, max: 500, labelRequired: false},
      article: {min: 200, max: 800, labelRequired: false},
      authorNoteMax: 280,
    };
    expect(limitsFromRules(rules)).toEqual({
      noteMax: 500,
      articleMin: 200,
      articleMax: 800,
      articleMaxHard: true,
    });
  });
});

describe('measureBody', () => {
  it('derives kind from the title and measures chars/words of the body', () => {
    expect(measureBody('', 'hello there')).toEqual({kind: 'note', chars: 11, words: 2});
    expect(measureBody('T', 'one two three')).toEqual({kind: 'article', chars: 13, words: 3});
  });
  it('excludes an inline picture token from the char/word count (a picture is not prose)', () => {
    // The multi-KB base64 of a picture must never count against the note limit.
    expect(measureBody('', 'hi [[pic:2;2;AAAA]]')).toEqual({kind: 'note', chars: 2, words: 1});
    // A picture-only body measures as zero prose (validateWrite treats it as media, not empty).
    expect(measureBody('', '[[pic:2;2;AAAA]]')).toEqual({kind: 'note', chars: 0, words: 0});
  });
});
