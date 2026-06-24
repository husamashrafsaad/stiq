import {
  BRIDGE_LADDER,
  DEFAULT_TRANSPORT,
  buildStartConfig,
  buildTorrcBridgeLines,
  defaultBridgeLines,
} from './bridges';

describe('bridge config', () => {
  it('defaults to obfs4', () => {
    expect(DEFAULT_TRANSPORT).toBe('obfs4');
  });

  it('builds an obfs4 start config by default', () => {
    const cfg = buildStartConfig();
    expect(cfg.transport).toBe('obfs4');
    expect(cfg.bridgeLines.length).toBeGreaterThan(0);
    expect(cfg.socksPort).toBe(0); // auto-pick
  });

  it('honors the snowflake transport and custom bridge lines', () => {
    const cfg = buildStartConfig({
      transport: 'snowflake',
      bridgeLines: ['snowflake 192.0.2.9:80 ABCD url=https://example/'],
      socksPort: 9999,
    });
    expect(cfg.transport).toBe('snowflake');
    expect(cfg.bridgeLines).toHaveLength(1);
    expect(cfg.socksPort).toBe(9999);
  });

  it('falls back to default snowflake bridges when none provided', () => {
    expect(defaultBridgeLines('snowflake')[0]).toMatch(/^snowflake /);
    expect(defaultBridgeLines('obfs4')[0]).toMatch(/^obfs4 /);
  });

  it('emits UseBridges + Bridge torrc lines', () => {
    const lines = buildTorrcBridgeLines(['obfs4 1.2.3.4:443 FP cert=x iat-mode=0']);
    expect(lines[0]).toBe('UseBridges 1');
    expect(lines[1]).toBe('Bridge obfs4 1.2.3.4:443 FP cert=x iat-mode=0');
  });

  it('refuses to enable bridges with an empty list', () => {
    expect(() => buildTorrcBridgeLines([])).toThrow();
  });

  it('orders the bridge ladder fastest→most-evasive and excludes direct', () => {
    expect(BRIDGE_LADDER).toEqual(['webtunnel', 'obfs4', 'snowflake']);
    expect(BRIDGE_LADDER).not.toContain('direct');
    // Every ladder tier must have a usable default bridge set so escalation never dead-ends
    // on a transport with nothing to dial (webtunnel is fetched at runtime, so allow empty).
    expect(defaultBridgeLines('obfs4').length).toBeGreaterThan(0);
    expect(defaultBridgeLines('snowflake').length).toBeGreaterThan(0);
  });
});
