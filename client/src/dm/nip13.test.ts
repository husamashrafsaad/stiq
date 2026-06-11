import {getPublicKey, generateSecretKey, getEventHash} from 'nostr-tools/pure';
import {countLeadingZeroBits, mineEvent} from './nip13';

describe('NIP-13 proof-of-work', () => {
  it('counts leading zero bits', () => {
    expect(countLeadingZeroBits('ffff')).toBe(0);
    expect(countLeadingZeroBits('00ff')).toBe(8);
    expect(countLeadingZeroBits('01ff')).toBe(7);
    expect(countLeadingZeroBits('000f')).toBe(12);
  });

  it('mines an event to the target difficulty', () => {
    const difficulty = 8;
    const mined = mineEvent(
      {
        pubkey: getPublicKey(generateSecretKey()),
        kind: 1059,
        created_at: 1000,
        tags: [],
        content: 'x',
      },
      difficulty,
    );
    expect(countLeadingZeroBits(getEventHash(mined))).toBeGreaterThanOrEqual(difficulty);
    expect(mined.tags.some(t => t[0] === 'nonce' && t[2] === '8')).toBe(true);
  });
});
