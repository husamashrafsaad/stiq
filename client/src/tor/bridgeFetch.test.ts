import {fetchFreshBridges} from './bridgeFetch';

/**
 * A moat API response shaped exactly as moatPost() parses it
 * (json.data[0].settings.bridges.bridge_strings).
 */
const moatOk = {
  data: [{settings: {bridges: {bridge_strings: ['obfs4 1.2.3.4:443 ABC cert=x iat-mode=0']}}}],
};

function mockFetch(seen: string[]): void {
  global.fetch = jest.fn(async (url: string) => {
    seen.push(url);
    return {ok: true, json: async () => moatOk} as unknown as Response;
  }) as unknown as typeof fetch;
}

describe('fetchFreshBridges — hop selection (audit #50)', () => {
  beforeEach(() => {
    // Fake timers so the per-attempt `timeout()` setTimeout never lingers as a real handle; the
    // fetch mock resolves via microtasks, so no timer advance is needed.
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('frontedOnly uses ONLY the domain-fronted CDN hop — never the non-fronted direct or GitHub hops', async () => {
    const seen: string[] = [];
    mockFetch(seen);

    const bridges = await fetchFreshBridges('obfs4', {frontedOnly: true});

    expect(bridges.length).toBeGreaterThan(0);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain('cdn77'); // the CDN77 front
    expect(seen.some(u => u.includes('bridges.torproject.org'))).toBe(false); // no direct hop
    expect(seen.some(u => u.includes('githubusercontent.com'))).toBe(false); // no GitHub hop
  });

  it('default (no opts) still tries the non-fronted direct hop first', async () => {
    const seen: string[] = [];
    mockFetch(seen);

    await fetchFreshBridges('obfs4');

    expect(seen[0]).toContain('bridges.torproject.org');
  });
});
