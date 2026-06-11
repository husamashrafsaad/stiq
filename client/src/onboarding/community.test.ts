import {encodeCommunity, parseCommunity} from './community';

const ONION = `ws://${'a'.repeat(56)}.onion`;
const ISSUER = 'TUlJQklqQU5CZ2tx'; // opaque base64-ish issuer key

describe('community bootstrap', () => {
  it('round-trips', () => {
    const text = encodeCommunity({relayUrl: ONION, issuerPublicKey: ISSUER});
    const parsed = parseCommunity(text);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.community.relayUrl).toBe(ONION);
      expect(parsed.community.issuerPublicKey).toBe(ISSUER);
    }
  });

  it('rejects a non-stiq code', () => {
    expect(parseCommunity('https://evil.example').ok).toBe(false);
  });

  it('rejects a clearnet relay', () => {
    expect(parseCommunity(`stiq:community:1;ws://relay.example.com;${ISSUER}`).ok).toBe(false);
  });

  it('rejects a missing issuer key', () => {
    expect(parseCommunity(`stiq:community:1;${ONION};`).ok).toBe(false);
  });

  it('rejects an unsupported version', () => {
    expect(parseCommunity(`stiq:community:2;${ONION};${ISSUER}`).ok).toBe(false);
  });
});
