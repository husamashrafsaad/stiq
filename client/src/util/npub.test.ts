import {nip19} from 'nostr-tools';
import {safeNpubEncode} from './npub';

describe('safeNpubEncode', () => {
  it('encodes a valid 32-byte hex pubkey to npub', () => {
    const hex = '0'.repeat(64);
    expect(safeNpubEncode(hex)).toBe(nip19.npubEncode(hex));
    expect(safeNpubEncode(hex).startsWith('npub1')).toBe(true);
  });
  it('falls back to the raw input on malformed hex', () => {
    expect(safeNpubEncode('not-hex')).toBe('not-hex');
    expect(safeNpubEncode('xyz')).toBe('xyz');
  });
});
