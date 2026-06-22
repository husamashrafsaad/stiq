import {qualifiesAsInsight, availableLabels, paragraphsOf} from './labels';

const para = (n: number): string => 'x'.repeat(n);

describe('qualifiesAsInsight', () => {
  it('rejects short posts', () => {
    expect(qualifiesAsInsight('too short')).toBe(false);
  });

  it('rejects when under 3 paragraphs even if long', () => {
    const body = `${para(300)}\n\n${para(300)}`;
    expect(paragraphsOf(body).length).toBe(2);
    expect(qualifiesAsInsight(body)).toBe(false);
  });

  it('rejects when a paragraph is under 150 chars', () => {
    const body = `${para(200)}\n\n${para(200)}\n\n${para(100)}`;
    expect(qualifiesAsInsight(body)).toBe(false);
  });

  it('rejects when total is not over 550 chars', () => {
    // 3 paragraphs of exactly 150 = 450 total, under the 550 threshold.
    const body = `${para(150)}\n\n${para(150)}\n\n${para(150)}`;
    expect(qualifiesAsInsight(body)).toBe(false);
  });

  it('accepts 3 paragraphs each >=150 chars and total >550', () => {
    const body = `${para(200)}\n\n${para(200)}\n\n${para(200)}`;
    expect(qualifiesAsInsight(body)).toBe(true);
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
    const body = `${para(200)}\n\n${para(200)}\n\n${para(200)}`;
    expect(availableLabels('Title', body)).toContain('insight');
  });
});
