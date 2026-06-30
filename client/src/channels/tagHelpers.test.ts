import type {Event} from 'nostr-tools/pure';
import {tagValue} from './tagHelpers';

function ev(tags: string[][]): Event {
  return {tags} as Event;
}

describe('tagValue', () => {
  it('returns the first value of the first matching named tag', () => {
    expect(tagValue(ev([['e', 'id1'], ['p', 'pk1']]), 'p')).toBe('pk1');
  });
  it('skips empty-value tags', () => {
    expect(tagValue(ev([['d', ''], ['d', 'real']]), 'd')).toBe('real');
  });
  it('returns undefined when absent', () => {
    expect(tagValue(ev([['e', 'id1']]), 'x')).toBeUndefined();
  });
});
