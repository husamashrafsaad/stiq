import {qualifiesAsInsight, availableLabels, paragraphsOf} from './labels';

const para = (n: number): string => 'x'.repeat(n);
const sentences = (n: number): string => Array.from({length: n}, () => 'word '.repeat(15).trim() + '.').join(' ');

describe('qualifiesAsInsight', () => {
  it('rejects short posts', () => {
    expect(qualifiesAsInsight('too short')).toBe(false);
  });

  it('rejects a long body with too little structure (one blob, few sentences)', () => {
    // 450 chars, no line breaks, only 2 sentences → neither gate met.
    const body = `${para(220)}. ${para(220)}.`;
    expect(qualifiesAsInsight(body)).toBe(false);
  });

  it('accepts 3+ paragraphs split on single newlines, over the length threshold', () => {
    const body = `${para(150)}\n${para(150)}\n${para(150)}`;
    expect(paragraphsOf(body).length).toBe(3);
    expect(qualifiesAsInsight(body)).toBe(true);
  });

  it('accepts a long unbroken body via its sentence count', () => {
    const body = sentences(6); // 6 sentences, well over 400 chars, no line breaks
    expect(paragraphsOf(body).length).toBe(1);
    expect(qualifiesAsInsight(body)).toBe(true);
  });

  it('rejects when over 400 chars but only 2 paragraphs and 2 sentences', () => {
    const body = `${para(220)}.\n${para(220)}.`;
    expect(qualifiesAsInsight(body)).toBe(false);
  });
});

describe('availableLabels', () => {
  it('offers nothing without a title', () => {
    expect(availableLabels('', 'anything')).toEqual([]);
  });

  it('offers the non-insight labels with a title but a short body', () => {
    const labels = availableLabels('Title', 'short');
    expect(labels).toEqual(['question', 'discussion', 'personal', 'fun']);
  });

  it('offers insight too once the body qualifies', () => {
    const body = `${para(150)}\n${para(150)}\n${para(150)}`;
    expect(availableLabels('Title', body)).toContain('insight');
  });
});
