import {encodeJoinCode, parseJoinCode, isInviteCode, JOIN_PREFIX} from './join';
import type {Community} from './community';

const ONION = `ws://${'a'.repeat(56)}.onion`;
const ISSUER = 'TUlJQklqQU5CZ2tx'; // opaque base64-ish issuer key
const INVITE = 'STIQ-ABCD-2345-MNPQ';
const ORG_PUB = 'f'.repeat(64);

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

  it('rejects an unsupported version', () => {
    const text = encodeJoinCode({
      community: {relayUrl: ONION, issuerPublicKey: ISSUER},
      inviteCode: INVITE,
    }).replace(`${JOIN_PREFIX}1:`, `${JOIN_PREFIX}2:`);
    expect(parseJoinCode(text).ok).toBe(false);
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
