import {bytesToBase64, base64ToBytes} from './base64';

describe('base64', () => {
  it('matches known vectors (StdEncoding)', () => {
    expect(bytesToBase64(new Uint8Array([]))).toBe('');
    expect(bytesToBase64(new Uint8Array([102]))).toBe('Zg==');
    expect(bytesToBase64(new Uint8Array([102, 111]))).toBe('Zm8=');
    expect(bytesToBase64(new Uint8Array([102, 111, 111]))).toBe('Zm9v');
  });

  it('round-trips arbitrary bytes', () => {
    const bytes = new Uint8Array([0, 1, 2, 250, 251, 252, 253, 254, 255, 42]);
    expect(base64ToBytes(bytesToBase64(bytes))).toEqual(bytes);
  });

  it('throws on invalid input', () => {
    expect(() => base64ToBytes('not*base64')).toThrow();
  });
});
