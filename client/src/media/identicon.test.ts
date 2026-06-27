import {bannerColors, buildIdenticon} from './identicon';

const HEX = /^#[0-9a-f]{6}$/;

describe('buildIdenticon', () => {
  it('is deterministic for a seed', () => {
    expect(buildIdenticon('npub1abc')).toEqual(buildIdenticon('npub1abc'));
  });

  it('differs across seeds', () => {
    expect(buildIdenticon('a').cells).not.toEqual(buildIdenticon('b').cells);
  });

  it('produces a mirrored size*size grid and valid colors', () => {
    const ic = buildIdenticon('seed', 5);
    expect(ic.cells).toHaveLength(25);
    expect(ic.color).toMatch(HEX);
    expect(ic.background).toMatch(HEX);
    for (let y = 0; y < 5; y++) {
      for (let x = 0; x < 5; x++) {
        expect(ic.cells[y * 5 + x]).toBe(ic.cells[y * 5 + (5 - 1 - x)]);
      }
    }
  });
});

describe('bannerColors', () => {
  it('returns n deterministic valid colors', () => {
    const a = bannerColors('post-id', 5);
    expect(a).toHaveLength(5);
    a.forEach(c => expect(c).toMatch(HEX));
    expect(bannerColors('post-id', 5)).toEqual(a);
  });
});
