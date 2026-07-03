import {
  packPicture,
  unpackPicture,
  encodeInlinePicture,
  extractInlinePictures,
  decodePicture,
  stripInlinePictures,
  hasInlinePicture,
  inlinePictureSummary,
  base64ByteLength,
  MAX_PICTURE_BYTES,
} from './picture';
import {pixelate, quantise, weight, type PixelResult} from './pixelEngine';

/** A tiny synthetic source square (a 4×4 red/blue checker) for deterministic tests. */
function checkerSource(size: number): Uint8Array {
  const src = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const o = (y * size + x) * 4;
      const red = (x + y) % 2 === 0;
      src[o] = red ? 220 : 20;
      src[o + 1] = 20;
      src[o + 2] = red ? 20 : 220;
      src[o + 3] = 255;
    }
  }
  return src;
}

function sampleResult(res = 16, colours = 16): PixelResult {
  return pixelate(checkerSource(32), 32, {zoom: 1, panX: 0, panY: 0, rot: 0}, res, colours, 'none');
}

describe('picture token codec', () => {
  it('round-trips a picture through pack/unpack', () => {
    const result = sampleResult(16, 16);
    const raw = packPicture(result, 'ordered');
    const decoded = unpackPicture(raw);
    expect(decoded).not.toBeNull();
    expect(decoded!.res).toBe(16);
    expect(decoded!.colours).toBe(16);
    expect(decoded!.dither).toBe('ordered');
    expect(Array.from(decoded!.indices)).toEqual(Array.from(result.indices));
    expect(decoded!.palette).toEqual(result.palette);
  });

  it('round-trips through the inline body token, preserving the label', () => {
    const result = sampleResult(16, 32);
    const token = encodeInlinePicture(result, 'atkinson', 'Dusk · from the roof');
    const body = `look at this\n\n${token}\n\nnice right?`;
    expect(hasInlinePicture(body)).toBe(true);
    const pics = extractInlinePictures(body);
    expect(pics).toHaveLength(1);
    expect(pics[0]!.label).toBe('Dusk · from the roof');
    expect(pics[0]!.res).toBe(16);
    expect(pics[0]!.colours).toBe(32);
    // Decoding is deferred to tap.
    const decoded = decodePicture(pics[0]!);
    expect(decoded).not.toBeNull();
    expect(decoded!.dither).toBe('atkinson');
    expect(Array.from(decoded!.indices)).toEqual(Array.from(result.indices));
  });

  it('strips tokens from a body and summarises a picture-only body', () => {
    const token = encodeInlinePicture(sampleResult(), 'none', 'roof');
    expect(stripInlinePictures(`hi ${token} bye`).trim()).toBe('hi  bye'.trim());
    expect(inlinePictureSummary(token)).toBe('▦ Picture');
    expect(inlinePictureSummary(`caption ${token}`)).toBe('caption');
    expect(inlinePictureSummary('no picture here')).toBe('no picture here');
    // A picture-only body never leaks its base64 into a one-line preview.
    expect(inlinePictureSummary(token).includes('[[pic:')).toBe(false);
  });

  it('extracts multiple pictures in document order', () => {
    const a = encodeInlinePicture(sampleResult(16, 16), 'ordered', 'one');
    const b = encodeInlinePicture(sampleResult(16, 16), 'ordered', 'two');
    const pics = extractInlinePictures(`${a} middle ${b}`);
    expect(pics.map(p => p.label)).toEqual(['one', 'two']);
  });

  it('skips a malformed or oversized token instead of rendering it', () => {
    expect(extractInlinePictures('[[pic:16;16;;????]]')).toHaveLength(0); // not base64
    const huge = 'A'.repeat(MAX_PICTURE_BYTES * 2);
    expect(extractInlinePictures(`[[pic:256;64;;${huge}]]`)).toHaveLength(0);
    expect(unpackPicture(new Uint8Array([1, 2, 3]))).toBeNull(); // bad magic/short
  });

  it('token size tracks weight() closely (allowance gate parity)', () => {
    for (const [res, colours] of [[48, 16], [64, 32], [128, 32], [256, 64]] as const) {
      const token = encodeInlinePicture(sampleResult(res, colours), 'ordered');
      const m = /;([A-Za-z0-9+/=]+)\]\]$/.exec(token)!;
      const b64len = m[1]!.length;
      // weight() predicts the base64 length within base64's 4-char padding granularity.
      expect(Math.abs(b64len - weight(res, colours))).toBeLessThanOrEqual(4);
    }
  });

  it('base64ByteLength matches the decoded length', () => {
    const raw = packPicture(sampleResult(16, 16), 'none');
    const b64 = encodeInlinePicture(sampleResult(16, 16), 'none').match(/;([A-Za-z0-9+/=]+)\]\]$/)![1]!;
    expect(base64ByteLength(b64)).toBe(raw.length);
  });

  it('quantise produces indices within palette bounds', () => {
    const src = checkerSource(32);
    const data = new Uint8ClampedArray(src);
    const r = quantise(data, 32, 16, 'ordered');
    expect(r.palette.length).toBeLessThanOrEqual(16);
    for (const idx of r.indices) expect(idx).toBeLessThan(r.palette.length);
  });
});
