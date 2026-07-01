import {
  DEFAULT_LABELS,
  encodeLabels,
  parseLabels,
  parseLabelsEvent,
  labelMetaFor,
} from './labels';

describe('label config', () => {
  it('seeds defaults from the five built-in labels', () => {
    expect(DEFAULT_LABELS.map(l => l.id)).toEqual([
      'insight',
      'question',
      'discussion',
      'personal',
      'fun',
    ]);
  });

  it('round-trips through the compact wire format', () => {
    expect(parseLabels(encodeLabels(DEFAULT_LABELS))).toEqual(DEFAULT_LABELS);
  });

  it('skips entries without an id and sorts by order', () => {
    const parsed = parseLabels({
      lbls: [
        {id: 'b', nm: 'B', c: '#111111', o: 1},
        {nm: 'no id', o: 0},
        {id: 'a', nm: 'A', c: '#222222', o: 0},
      ],
    });
    expect(parsed?.map(l => l.id)).toEqual(['a', 'b']);
  });

  it('returns null when the label list is absent or malformed', () => {
    expect(parseLabels({})).toBeNull();
    expect(parseLabelsEvent('not json')).toBeNull();
  });

  it('parses each label’s post-type scope (a), defaulting to all', () => {
    const parsed = parseLabels({
      lbls: [
        {id: 'tip', nm: 'Tip', c: '#111111', o: 0, a: 'article'},
        {id: 'hot', nm: 'Hot', c: '#222222', o: 1, a: 'note'},
        {id: 'any', nm: 'Any', c: '#333333', o: 2},
        {id: 'bad', nm: 'Bad', c: '#444444', o: 3, a: 'nonsense'},
      ],
    });
    expect(parsed?.map(l => l.appliesTo)).toEqual(['article', 'note', 'all', 'all']);
  });

  it('resolves a known label to an upper-cased chip', () => {
    const meta = labelMetaFor('insight', DEFAULT_LABELS);
    expect(meta.text).toBe('INSIGHT');
    expect(meta.color).toBe('#6f90c0');
  });

  it('falls back to a neutral chip for a since-deleted label', () => {
    const meta = labelMetaFor('ghost', DEFAULT_LABELS);
    expect(meta.text).toBe('GHOST');
    expect(meta.color).toBe('#8a8f98');
    expect(meta.bg).toBe('#8a8f9826');
  });
});
