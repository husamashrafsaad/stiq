import {encodeJoinCode, parseJoinCode, isInviteCode, JOIN_PREFIX} from './join';
import type {Community} from './community';
import {log} from '../util/log';

const ONION = `ws://${'a'.repeat(56)}.onion`;
const ISSUER = 'TUlJQklqQU5CZ2tx'; // opaque base64-ish issuer key
const INVITE = 'STIQ-ABCD-2345-MNPQ';
const ORG_PUB = 'f'.repeat(64);
// A structurally-valid 32-byte community key (base64) — parseJoinCode now enforces this width
// (mirrors decodeCommunityKey), so fixtures must decode to exactly 32 bytes, not just be "base64-ish".
const CK32 = Buffer.from(new Uint8Array(32).fill(3)).toString('base64');
// Purpose-specific issuer keys (base64 SPKI) — validated with the same isPlausibleIssuerKey bound as
// `ik`, so any decodable base64 within the SPKI ceiling round-trips.
const POST_KEY = Buffer.from('post-issuer-key').toString('base64');
const READ_KEY = Buffer.from('read-issuer-key').toString('base64');

const FULL: Community = {
  relayUrl: ONION,
  issuerPublicKey: ISSUER,
  name: 'Acme Community',
  organizerLabel: 'Alice; the organizer', // contains a ; to prove JSON wrapping is robust
  organizerPubkey: ORG_PUB,
};

describe('join code', () => {
  it('round-trips a full join code', () => {
    const text = encodeJoinCode({community: FULL, inviteCode: INVITE});
    expect(text.startsWith(`${JOIN_PREFIX}1:`)).toBe(true);
    const parsed = parseJoinCode(text);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.join.inviteCode).toBe(INVITE);
      expect(parsed.join.community).toEqual(FULL);
    }
  });

  it('round-trips a v3 join code carrying the shared community key (ck)', () => {
    const ck = CK32;
    const text = encodeJoinCode({community: {...FULL, communityKey: ck}, inviteCode: INVITE});
    const parsed = parseJoinCode(text);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.join.community.communityKey).toBe(ck);
  });

  it('leaves communityKey undefined when the join code has no ck (legacy)', () => {
    const text = encodeJoinCode({community: FULL, inviteCode: INVITE});
    const parsed = parseJoinCode(text);
    expect(parsed.ok && parsed.join.community.communityKey).toBeUndefined();
  });

  it('round-trips a minimal join code (no optional fields)', () => {
    const text = encodeJoinCode({
      community: {relayUrl: ONION, issuerPublicKey: ISSUER},
      inviteCode: INVITE,
    });
    const parsed = parseJoinCode(text);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.join.community.name).toBeUndefined();
      expect(parsed.join.community.organizerPubkey).toBeUndefined();
    }
  });

  it('lower-cases input invite back to canonical upper-case', () => {
    const text = encodeJoinCode({
      community: {relayUrl: ONION, issuerPublicKey: ISSUER},
      inviteCode: INVITE.toLowerCase(),
    });
    const parsed = parseJoinCode(text);
    expect(parsed.ok && parsed.join.inviteCode).toBe(INVITE);
  });

  it('rejects a non-stiq code', () => {
    expect(parseJoinCode('https://evil.example').ok).toBe(false);
  });

  it('rejects garbage payload', () => {
    expect(parseJoinCode(`${JOIN_PREFIX}1:not-valid-base64-json`).ok).toBe(false);
  });

  it('rejects a clearnet relay', () => {
    const clearnet = encodeJoinCode({
      community: {relayUrl: 'ws://relay.example.com', issuerPublicKey: ISSUER},
      inviteCode: INVITE,
    });
    expect(parseJoinCode(clearnet).ok).toBe(false);
  });

  it('rejects a missing issuer key', () => {
    const bad = encodeJoinCode({
      community: {relayUrl: ONION, issuerPublicKey: ''} as Community,
      inviteCode: INVITE,
    });
    expect(parseJoinCode(bad).ok).toBe(false);
  });

  it('rejects an invalid invite', () => {
    const bad = encodeJoinCode({
      community: {relayUrl: ONION, issuerPublicKey: ISSUER},
      inviteCode: 'STIQ-ABCD-2345', // only 8 chars (old format)
    });
    expect(parseJoinCode(bad).ok).toBe(false);
  });

  it('rejects a below-minimum join code version', () => {
    const text = encodeJoinCode({
      community: {relayUrl: ONION, issuerPublicKey: ISSUER},
      inviteCode: INVITE,
    }).replace(`${JOIN_PREFIX}1:`, `${JOIN_PREFIX}0:`);
    expect(parseJoinCode(text).ok).toBe(false);
  });

  it('rejects a malformed (non-numeric) join code version', () => {
    const text = encodeJoinCode({
      community: {relayUrl: ONION, issuerPublicKey: ISSUER},
      inviteCode: INVITE,
    }).replace(`${JOIN_PREFIX}1:`, `${JOIN_PREFIX}abc:`);
    expect(parseJoinCode(text).ok).toBe(false);
  });

  // Forward-compat (Architecture Component 8): a join code from a newer client/organizer is no
  // longer an outright reject — the envelope is JSON, so unknown keys are already harmless; the
  // known fields still parse and we just warn instead of bricking the un-upgraded client.
  it('accepts a newer-than-known join code version, parsing known fields and warning', () => {
    const warnSpy = jest.spyOn(log, 'warn').mockImplementation(() => {});
    const text = encodeJoinCode({
      community: {relayUrl: ONION, issuerPublicKey: ISSUER},
      inviteCode: INVITE,
    }).replace(`${JOIN_PREFIX}1:`, `${JOIN_PREFIX}2:`);
    const parsed = parseJoinCode(text);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.join.inviteCode).toBe(INVITE);
      expect(parsed.join.community.relayUrl).toBe(ONION);
      expect(parsed.join.community.issuerPublicKey).toBe(ISSUER);
    }
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });
});

// T8 deep-link hardening: a join code is attacker-reachable (any web page can fire stiq://join),
// so the parser bounds and structurally validates every field before it reaches crypto/UI.
describe('join code — T8 hardening', () => {
  it('rejects an oversize join code before parsing', () => {
    const huge = `${JOIN_PREFIX}1:${'a'.repeat(5000)}`;
    expect(parseJoinCode(huge).ok).toBe(false);
  });

  it('rejects a non-base64 issuer key', () => {
    const bad = encodeJoinCode({
      community: {relayUrl: ONION, issuerPublicKey: 'not valid base64 %%%'},
      inviteCode: INVITE,
    });
    expect(parseJoinCode(bad).ok).toBe(false);
  });

  it('rejects an oversize issuer key', () => {
    // 2732 base64 chars decode to ~2049 bytes, just past the 2048-byte SPKI ceiling, while the
    // whole code stays under the length cap so it is the issuer-size check that rejects it.
    const bad = encodeJoinCode({
      community: {relayUrl: ONION, issuerPublicKey: 'A'.repeat(2732)},
      inviteCode: INVITE,
    });
    expect(parseJoinCode(bad).ok).toBe(false);
  });

  it('rejects a malformed organizer pubkey (not 64-hex)', () => {
    const bad = encodeJoinCode({
      community: {relayUrl: ONION, issuerPublicKey: ISSUER, organizerPubkey: 'nothex'},
      inviteCode: INVITE,
    });
    expect(parseJoinCode(bad).ok).toBe(false);
  });

  it('rejects an oversize community name', () => {
    const bad = encodeJoinCode({
      community: {relayUrl: ONION, issuerPublicKey: ISSUER, name: 'x'.repeat(300)},
      inviteCode: INVITE,
    });
    expect(parseJoinCode(bad).ok).toBe(false);
  });

  it('still accepts a well-formed code at the boundary', () => {
    const ok = encodeJoinCode({
      community: {relayUrl: ONION, issuerPublicKey: ISSUER, organizerPubkey: ORG_PUB, name: 'Acme'},
      inviteCode: INVITE,
    });
    expect(parseJoinCode(ok).ok).toBe(true);
  });

  // #77: ck was previously accepted as any non-empty string; must now match the same 32-byte
  // width the community key is used at (attribution decryption / NIP-44 conversation key).
  it('rejects a malformed community key (ck, wrong length)', () => {
    const shortCk = Buffer.from(new Uint8Array(6).fill(1)).toString('base64');
    const bad = encodeJoinCode({community: {...FULL, communityKey: shortCk}, inviteCode: INVITE});
    expect(parseJoinCode(bad).ok).toBe(false);
  });

  it('rejects a malformed community key (ck, not base64)', () => {
    const bad = encodeJoinCode({community: {...FULL, communityKey: 'not valid base64 %%%'}, inviteCode: INVITE});
    expect(parseJoinCode(bad).ok).toBe(false);
  });

  it('still accepts a well-formed ck at the boundary', () => {
    const ok = encodeJoinCode({community: {...FULL, communityKey: CK32}, inviteCode: INVITE});
    expect(parseJoinCode(ok).ok).toBe(true);
  });
});

// Token domain separation (#3/#4/#29): the join code carries the organizer's purpose keys pk (K_post)
// / rk (K_read) so the client can blind posting/read tokens under the right key. Absent ⇒ the draws
// fall back to the single issuer key, byte-identical to a pre-domain-separation community.
describe('join code — token domain separation (pk/rk)', () => {
  it('round-trips the posting + read issuer keys (pk/rk)', () => {
    const text = encodeJoinCode({
      community: {...FULL, postIssuerPublicKey: POST_KEY, readIssuerPublicKey: READ_KEY},
      inviteCode: INVITE,
    });
    const parsed = parseJoinCode(text);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.join.community.postIssuerPublicKey).toBe(POST_KEY);
      expect(parsed.join.community.readIssuerPublicKey).toBe(READ_KEY);
    }
  });

  it('leaves pk/rk undefined when the join code omits them (single-key / legacy)', () => {
    const text = encodeJoinCode({community: FULL, inviteCode: INVITE});
    const parsed = parseJoinCode(text);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.join.community.postIssuerPublicKey).toBeUndefined();
      expect(parsed.join.community.readIssuerPublicKey).toBeUndefined();
    }
  });

  it('rejects a malformed posting issuer key (pk, not base64)', () => {
    const bad = encodeJoinCode({
      community: {...FULL, postIssuerPublicKey: 'not valid base64 %%%'},
      inviteCode: INVITE,
    });
    expect(parseJoinCode(bad).ok).toBe(false);
  });

  it('rejects an oversize read issuer key (rk, past the SPKI ceiling)', () => {
    // 2732 base64 chars decode to ~2049 bytes, just past the 2048-byte SPKI ceiling — the same bound
    // isPlausibleIssuerKey enforces on `ik`.
    const bad = encodeJoinCode({
      community: {...FULL, readIssuerPublicKey: 'A'.repeat(2732)},
      inviteCode: INVITE,
    });
    expect(parseJoinCode(bad).ok).toBe(false);
  });

  it('still accepts well-formed pk/rk at the boundary', () => {
    const ok = encodeJoinCode({
      community: {...FULL, postIssuerPublicKey: POST_KEY, readIssuerPublicKey: READ_KEY},
      inviteCode: INVITE,
    });
    expect(parseJoinCode(ok).ok).toBe(true);
  });
});

describe('cross-impl: organizer-produced join code', () => {
  // Produced by the organizer's buildJoinCode() (issuer/organizer-server.mjs) — pinning the
  // wire format so the two implementations can't silently drift.
  const FROM_ORGANIZER =
    'stiq:join:1:eyJ2IjoxLCJyIjoid3M6Ly9hYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYS5vbmlvbiIsImNuIjoiQWNtZSIsIm9uIjoiQWxpY2UiLCJpayI6IklTU1VFUktFWUI2NCIsIm9wIjoiZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZiIsImkiOiJTVElRLUFCQ0QtMjM0NS1NTlBRIn0';

  it('parses what the organizer server emits', () => {
    const parsed = parseJoinCode(FROM_ORGANIZER);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.join.inviteCode).toBe('STIQ-ABCD-2345-MNPQ');
      expect(parsed.join.community.name).toBe('Acme');
      expect(parsed.join.community.organizerLabel).toBe('Alice');
      expect(parsed.join.community.organizerPubkey).toBe('f'.repeat(64));
      expect(parsed.join.community.issuerPublicKey).toBe('ISSUERKEYB64');
    }
  });
});

describe('isInviteCode', () => {
  it('accepts a 12-char three-group code', () => {
    expect(isInviteCode('STIQ-ABCD-2345-MNPQ')).toBe(true);
    expect(isInviteCode('stiq-abcd-2345-mnpq')).toBe(true);
  });
  it('rejects the old two-group code', () => {
    expect(isInviteCode('STIQ-ABCD-2345')).toBe(false);
  });
});
