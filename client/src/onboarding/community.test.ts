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

  it('v3 round-trips the community key', () => {
    const NPUB = 'npub1' + 'q'.repeat(58);
    const CK = Buffer.from(new Uint8Array(32).fill(7)).toString('base64');
    const text = encodeCommunity({
      relayUrl: ONION,
      issuerPublicKey: ISSUER,
      organizerNpub: NPUB,
      communityKey: CK,
    });
    expect(text.startsWith('stiq:community:3;')).toBe(true);
    const parsed = parseCommunity(text);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.community.organizerNpub).toBe(NPUB);
      expect(parsed.community.communityKey).toBe(CK);
    }
  });

  it('v2 codes still parse (no community key)', () => {
    const parsed = parseCommunity(`stiq:community:2;${ONION};${ISSUER}`);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.community.communityKey).toBeUndefined();
  });

  it('rejects a clearnet relay', () => {
    expect(parseCommunity(`stiq:community:1;ws://relay.example.com;${ISSUER}`).ok).toBe(false);
  });

  it('rejects a missing issuer key', () => {
    expect(parseCommunity(`stiq:community:1;${ONION};`).ok).toBe(false);
  });

  it('rejects an unsupported version', () => {
    expect(parseCommunity(`stiq:community:9;${ONION};${ISSUER}`).ok).toBe(false);
  });

  it('parses a v1 code with no organizer (back-compat)', () => {
    const parsed = parseCommunity(`stiq:community:1;${ONION};${ISSUER}`);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.community.organizerNpub).toBeUndefined();
    }
  });

  it('round-trips a v2 code with an organizer npub', () => {
    const npub = 'npub1' + 'q'.repeat(58);
    const text = encodeCommunity({relayUrl: ONION, issuerPublicKey: ISSUER, organizerNpub: npub});
    const parsed = parseCommunity(text);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.community.organizerNpub).toBe(npub);
    }
  });

  it('rejects a v2 organizer field that is not an npub', () => {
    expect(parseCommunity(`stiq:community:2;${ONION};${ISSUER};deadbeef`).ok).toBe(false);
  });

  it('round-trips a v3 code carrying the shared community key', () => {
    const npub = 'npub1' + 'q'.repeat(58);
    const ck = 'Y29tbXVuaXR5LWtleS0zMi1ieXRlcy1iYXNlNjQ='; // opaque base64 community key
    const text = encodeCommunity({
      relayUrl: ONION,
      issuerPublicKey: ISSUER,
      organizerNpub: npub,
      communityKey: ck,
    });
    expect(text.startsWith('stiq:community:3;')).toBe(true);
    const parsed = parseCommunity(text);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.community.organizerNpub).toBe(npub);
      expect(parsed.community.communityKey).toBe(ck);
    }
  });

  it('parses a raw v3 code and extracts the community key (5th field)', () => {
    const npub = 'npub1' + 'q'.repeat(58);
    const ck = 'a2V5YjY0';
    const parsed = parseCommunity(`stiq:community:3;${ONION};${ISSUER};${npub};${ck}`);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.community.communityKey).toBe(ck);
  });

  it('emits a v2 code (no key) when the community key is absent', () => {
    const npub = 'npub1' + 'q'.repeat(58);
    const text = encodeCommunity({relayUrl: ONION, issuerPublicKey: ISSUER, organizerNpub: npub});
    expect(text.startsWith('stiq:community:2;')).toBe(true);
    const parsed = parseCommunity(text);
    expect(parsed.ok && parsed.community.communityKey).toBeFalsy();
  });

  it('v4 round-trips the shared onion client-auth key', () => {
    const npub = 'npub1' + 'q'.repeat(58);
    const ck = 'a2V5YjY0';
    const authKey = 'A'.repeat(52); // 52-char base32 x25519 key
    const text = encodeCommunity({
      relayUrl: ONION,
      issuerPublicKey: ISSUER,
      organizerNpub: npub,
      communityKey: ck,
      onionAuthKey: authKey,
    });
    expect(text.startsWith('stiq:community:4;')).toBe(true);
    const parsed = parseCommunity(text);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.community.communityKey).toBe(ck);
      expect(parsed.community.onionAuthKey).toBe(authKey);
    }
  });

  it('falls back to a v3 code when the auth key is absent', () => {
    const npub = 'npub1' + 'q'.repeat(58);
    const ck = 'a2V5YjY0';
    const text = encodeCommunity({
      relayUrl: ONION,
      issuerPublicKey: ISSUER,
      organizerNpub: npub,
      communityKey: ck,
    });
    expect(text.startsWith('stiq:community:3;')).toBe(true);
    expect(parseCommunity(text).ok).toBe(true);
  });

  it('rejects a v4 code whose onion auth key is malformed', () => {
    const npub = 'npub1' + 'q'.repeat(58);
    const ck = 'a2V5YjY0';
    const parsed = parseCommunity(`stiq:community:4;${ONION};${ISSUER};${npub};${ck};not-base32`);
    expect(parsed.ok).toBe(false);
  });
});
