import {
  CAPS_SCHEMA_PURPOSE_FINGERPRINTS,
  defaultRelayCapabilities,
  fetchRelayCapabilities,
  fetchRelaySupportsNip29,
  parseRelayCapabilities,
  parseSupportedNips,
  supportsNip29,
} from './capabilities';
import {DM_POW_DIFFICULTY, ENROLL_POW_DIFFICULTY, RELAY_SUPPORTS_NIP29} from '../config';
import {GROUP_KINDS, SUBSCRIBED_KINDS} from '../contracts';

describe('parseRelayCapabilities', () => {
  it('parses a full stiq-capabilities block', () => {
    const doc = {
      supported_nips: [1, 11, 29, 77],
      limitation: {max_content_length: 8000, max_event_tags: 100, max_limit: 500},
      'stiq-capabilities': {
        schema_version: 3,
        enroll_pow: 16,
        dm_pow: 22,
        enforced: {blind_required: true, private_group_read_auth: true, bytes_per_token: 256, content_encryption: true},
        purpose_key_fingerprints: {posting: 'aaa', binding: 'bbb', read: 'ccc'},
        allowed_kinds: [1, 7, 1111],
      },
    };
    const caps = parseRelayCapabilities(doc);
    expect(caps.schemaVersion).toBe(3);
    expect(caps.enrollPow).toBe(16);
    expect(caps.dmPow).toBe(22);
    expect(caps.enforcedFlags).toEqual({
      blindRequired: true,
      privateGroupReadAuth: true,
      bytesPerToken: 256,
      contentEncryption: true,
    });
    expect(caps.purposeKeyFingerprints).toEqual({posting: 'aaa', binding: 'bbb', read: 'ccc'});
    expect(caps.allowedKinds).toEqual([1, 7, 1111]);
    expect(caps.limitation).toEqual({maxContentLength: 8000, maxEventTags: 100, maxLimit: 500});
    expect(caps.supportedNips).toEqual([1, 11, 29, 77]);
  });

  it('C5 ship-ahead safety: fallback schemaVersion is BELOW the purpose-fingerprint enforcement threshold', () => {
    // The C5 hard block only activates at/above CAPS_SCHEMA_PURPOSE_FINGERPRINTS. Today's fallback
    // caps (older relay / failed fetch) MUST report a schema below it, so enforcement can never
    // trigger a posting outage until a relay advertises a schema that pins the fingerprint format.
    expect(defaultRelayCapabilities().schemaVersion).toBeLessThan(CAPS_SCHEMA_PURPOSE_FINGERPRINTS);
  });

  it('accepts the underscore spelling stiq_capabilities', () => {
    const caps = parseRelayCapabilities({stiq_capabilities: {enroll_pow: 9, dm_pow: 19}});
    expect(caps.enrollPow).toBe(9);
    expect(caps.dmPow).toBe(19);
  });

  it('falls back to build constants when the stiq block is absent', () => {
    const caps = parseRelayCapabilities({supported_nips: [1, 11]});
    const def = defaultRelayCapabilities();
    expect(caps.enrollPow).toBe(ENROLL_POW_DIFFICULTY);
    expect(caps.dmPow).toBe(DM_POW_DIFFICULTY);
    expect(caps.schemaVersion).toBe(0);
    expect(caps.enforcedFlags.bytesPerToken).toBe(0);
    expect(caps.enforcedFlags.blindRequired).toBe(false);
    expect(caps.enforcedFlags.privateGroupReadAuth).toBe(false);
    // C7 read meter ships dark: absent block → contentEncryption false (subsystem inert).
    expect(caps.enforcedFlags.contentEncryption).toBe(false);
    expect(caps.purposeKeyFingerprints).toEqual({});
    expect(caps.allowedKinds).toEqual(def.allowedKinds);
    // supported_nips WAS advertised (and omits 29) → honoured over the constant.
    expect(caps.supportedNips).toEqual([1, 11]);
  });

  it('defaults allowedKinds to the client kind union (SUBSCRIBED_KINDS ∪ GROUP_KINDS)', () => {
    const def = defaultRelayCapabilities();
    const union = Array.from(new Set([...SUBSCRIBED_KINDS, ...GROUP_KINDS]));
    expect(def.allowedKinds).toEqual(union);
  });

  it('does not throw on malformed fields and degrades each to the fallback', () => {
    const doc = {
      supported_nips: 'not-an-array',
      limitation: 42,
      'stiq-capabilities': {
        schema_version: 'x',
        enroll_pow: null,
        dm_pow: {},
        enforced: 'nope',
        purpose_key_fingerprints: [1, 2],
        allowed_kinds: 'all',
      },
    };
    expect(() => parseRelayCapabilities(doc)).not.toThrow();
    const caps = parseRelayCapabilities(doc);
    expect(caps.enrollPow).toBe(ENROLL_POW_DIFFICULTY);
    expect(caps.dmPow).toBe(DM_POW_DIFFICULTY);
    expect(caps.schemaVersion).toBe(0);
    expect(caps.enforcedFlags.bytesPerToken).toBe(0);
    expect(caps.limitation).toEqual({});
    expect(caps.purposeKeyFingerprints).toEqual({});
    expect(caps.allowedKinds).toEqual(defaultRelayCapabilities().allowedKinds);
    // supported_nips malformed → constant fallback (RELAY_SUPPORTS_NIP29).
    expect(caps.supportedNips).toEqual(RELAY_SUPPORTS_NIP29 ? [29] : []);
  });

  it('degrades individual malformed enforced/limitation sub-fields but keeps the valid ones', () => {
    const caps = parseRelayCapabilities({
      limitation: {max_content_length: 4096, max_event_tags: 'nope'},
      'stiq-capabilities': {
        enroll_pow: 14,
        enforced: {blind_required: true, bytes_per_token: 'x'},
      },
    });
    expect(caps.enrollPow).toBe(14);
    expect(caps.limitation).toEqual({maxContentLength: 4096}); // max_event_tags dropped, not thrown
    expect(caps.enforcedFlags.blindRequired).toBe(true);
    expect(caps.enforcedFlags.bytesPerToken).toBe(0); // bad value → fallback
  });

  it('never throws on non-object input and returns the fallback', () => {
    for (const bad of [null, undefined, 42, 'x', true, []]) {
      expect(() => parseRelayCapabilities(bad)).not.toThrow();
      expect(parseRelayCapabilities(bad)).toEqual(defaultRelayCapabilities());
    }
  });

  describe('C7 content-encryption read-meter flag (SHIPS DARK)', () => {
    it('defaults OFF in the constant fallback so the whole subsystem is inert', () => {
      expect(defaultRelayCapabilities().enforcedFlags.contentEncryption).toBe(false);
    });

    it('activates only when the relay explicitly advertises enforced.content_encryption: true', () => {
      expect(
        parseRelayCapabilities({'stiq-capabilities': {enforced: {content_encryption: true}}})
          .enforcedFlags.contentEncryption,
      ).toBe(true);
    });

    it('stays OFF for a malformed value or an enforced block that omits it', () => {
      expect(
        parseRelayCapabilities({'stiq-capabilities': {enforced: {content_encryption: 'yes'}}})
          .enforcedFlags.contentEncryption,
      ).toBe(false);
      expect(
        parseRelayCapabilities({'stiq-capabilities': {enforced: {blind_required: true}}})
          .enforcedFlags.contentEncryption,
      ).toBe(false);
    });
  });
});

describe('parseSupportedNips / supportsNip29 (back-compat)', () => {
  it('extracts supported_nips', () => {
    expect(parseSupportedNips({supported_nips: [1, 29, 77]})).toEqual([1, 29, 77]);
    expect(parseSupportedNips(null)).toEqual([]);
    expect(parseSupportedNips({})).toEqual([]);
    expect(parseSupportedNips({supported_nips: 'x'})).toEqual([]);
  });
  it('detects NIP-29', () => {
    expect(supportsNip29({supported_nips: [1, 11, 45]})).toBe(false);
    expect(supportsNip29({supported_nips: [29]})).toBe(true);
  });
});

describe('NIP-29 gate resolves from caps when present, from the build constant when absent', () => {
  it('reads NIP-29 from an advertised supported_nips', () => {
    expect(parseRelayCapabilities({supported_nips: [1, 29]}).supportedNips.includes(29)).toBe(true);
    expect(parseRelayCapabilities({supported_nips: [1, 11]}).supportedNips.includes(29)).toBe(false);
  });
  it('falls back to RELAY_SUPPORTS_NIP29 when supported_nips is absent', () => {
    expect(defaultRelayCapabilities().supportedNips.includes(29)).toBe(RELAY_SUPPORTS_NIP29);
    expect(parseRelayCapabilities({}).supportedNips.includes(29)).toBe(RELAY_SUPPORTS_NIP29);
  });
});

describe('fetchRelayCapabilities', () => {
  it('parses the fetched doc', async () => {
    const caps = await fetchRelayCapabilities(async () => ({'stiq-capabilities': {enroll_pow: 20}}));
    expect(caps.enrollPow).toBe(20);
  });
  it('returns the constant fallback when the getter rejects', async () => {
    const caps = await fetchRelayCapabilities(async () => {
      throw new Error('tor down');
    });
    expect(caps).toEqual(defaultRelayCapabilities());
  });
});

describe('fetchRelaySupportsNip29 (back-compat)', () => {
  it('resolves from the fetched doc', async () => {
    await expect(fetchRelaySupportsNip29(async () => ({supported_nips: [29]}))).resolves.toBe(true);
    await expect(fetchRelaySupportsNip29(async () => ({supported_nips: [1]}))).resolves.toBe(false);
  });
  it('resolves false when the getter rejects', async () => {
    await expect(
      fetchRelaySupportsNip29(async () => {
        throw new Error('tor down');
      }),
    ).resolves.toBe(false);
  });
});
