import {
  DEFAULT_TAG_POLICY,
  encodeTagPolicy,
  parseTagPolicy,
  parseTagPolicyEvent,
  type TagPolicy,
} from './tagPolicy';

describe('tagPolicy parse/encode', () => {
  it('round-trips through the compact wire format', () => {
    const policy: TagPolicy = {
      communityTags: ['news', 'help'],
      pinCommunityTags: false,
      allowMemberTags: false,
      maxTags: 3,
      tagScopes: {help: 'article', news: 'note'},
    };
    expect(parseTagPolicy(encodeTagPolicy(policy))).toEqual(policy);
  });

  it('defaults to the permissive policy for missing fields', () => {
    expect(parseTagPolicy({})).toEqual(DEFAULT_TAG_POLICY);
  });

  it('only carries non-all tag scopes on the wire (absent ⇒ all)', () => {
    const wire = encodeTagPolicy({
      ...DEFAULT_TAG_POLICY,
      communityTags: ['a', 'b'],
      tagScopes: {a: 'all', b: 'article'},
    });
    // 'a' is scoped 'all' so it is dropped from the wire; only 'b' survives.
    expect(wire.tsc).toEqual({b: 'article'});
    expect(parseTagPolicy(wire)?.tagScopes).toEqual({b: 'article'});
  });

  it('omits the tsc key entirely when no tag is scoped', () => {
    const wire = encodeTagPolicy(DEFAULT_TAG_POLICY);
    expect('tsc' in wire).toBe(false);
    expect(parseTagPolicy(wire)?.tagScopes).toEqual({});
  });

  it('ignores unrecognized scope values', () => {
    expect(parseTagPolicy({ct: ['x'], tsc: {x: 'nonsense'}})?.tagScopes).toEqual({});
  });

  it('returns null for malformed input', () => {
    expect(parseTagPolicy(null)).toBeNull();
    expect(parseTagPolicyEvent('{not json')).toBeNull();
  });
});
