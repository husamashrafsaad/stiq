import {TorManager, requireTorTransport} from './TorManager';
import {ScriptedTorBackend, UnavailableTorBackend} from './backend.fake';

describe('TorManager', () => {
  it('connects via a bridge on successful bootstrap and exposes the SOCKS proxy', async () => {
    const backend = new ScriptedTorBackend([
      {kind: 'starting'},
      {kind: 'bootstrapping', percent: 45},
      {kind: 'connected', socks: {host: '127.0.0.1', port: 9050}},
    ]);
    const manager = new TorManager(backend, {bootstrapTimeoutMs: 1000});

    const final = await manager.connect();

    expect(final).toBe('connected');
    expect(manager.getState()).toBe('connected');
    expect(manager.getSocksProxy()).toEqual({host: '127.0.0.1', port: 9050});
    // Defaults to the obfs4 transport (PLAN.md §3.2).
    expect(backend.lastConfig?.transport).toBe('obfs4');
    expect(requireTorTransport(manager)).toEqual({host: '127.0.0.1', port: 9050});
  });

  it('goes offline with NO clearnet fallback when the backend errors', async () => {
    const backend = new ScriptedTorBackend([
      {kind: 'starting'},
      {kind: 'error', message: 'bridge unreachable'},
    ]);
    const manager = new TorManager(backend);

    const final = await manager.connect();

    expect(final).toBe('offline');
    expect(manager.getSocksProxy()).toBeNull();
    expect(() => requireTorTransport(manager)).toThrow(/offline/);
  });

  it('goes offline when no native Tor module is installed', async () => {
    const manager = new TorManager(new UnavailableTorBackend());
    expect(await manager.connect()).toBe('offline');
    expect(manager.getSocksProxy()).toBeNull();
  });

  it('goes offline when Tor is force-failed by bootstrap timeout', async () => {
    jest.useFakeTimers();
    try {
      // Never emits connected/error — simulates a hung bootstrap.
      const backend = new ScriptedTorBackend([
        {kind: 'starting'},
        {kind: 'bootstrapping', percent: 10},
      ]);
      const manager = new TorManager(backend, {bootstrapTimeoutMs: 5000});

      const pending = manager.connect();
      expect(manager.getState()).toBe('connecting-bridge');
      jest.advanceTimersByTime(5000);

      expect(await pending).toBe('offline');
      expect(manager.getSocksProxy()).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it('honors a per-attempt bootstrap timeout override (warm path)', async () => {
    jest.useFakeTimers();
    try {
      const backend = new ScriptedTorBackend([
        {kind: 'starting'},
        {kind: 'bootstrapping', percent: 10},
      ]);
      // Long constructor default, short per-attempt override for the warm path.
      const manager = new TorManager(backend, {bootstrapTimeoutMs: 5 * 60_000});

      const pending = manager.connect({bootstrapTimeoutMs: 45_000});
      // Before the override deadline: still bootstrapping.
      jest.advanceTimersByTime(44_000);
      expect(manager.getState()).toBe('connecting-bridge');
      // Crossing the override deadline forces offline (not the 5-min default).
      jest.advanceTimersByTime(2_000);
      expect(await pending).toBe('offline');
    } finally {
      jest.useRealTimers();
    }
  });

  it('emits the full state sequence to subscribers', async () => {
    const backend = new ScriptedTorBackend([
      {kind: 'starting'},
      {kind: 'bootstrapping', percent: 80},
      {kind: 'connected', socks: {host: '127.0.0.1', port: 9050}},
    ]);
    const manager = new TorManager(backend, {bootstrapTimeoutMs: 1000});
    const seen: string[] = [];
    manager.onChange(s => seen.push(s));

    await manager.connect();

    expect(seen).toEqual(['starting-tor', 'connecting-bridge', 'connected']);
  });

  it('clears the SOCKS proxy after disconnect', async () => {
    const backend = new ScriptedTorBackend([
      {kind: 'connected', socks: {host: '127.0.0.1', port: 9050}},
    ]);
    const manager = new TorManager(backend, {bootstrapTimeoutMs: 1000});
    await manager.connect();
    expect(manager.getSocksProxy()).not.toBeNull();

    await manager.disconnect();

    expect(manager.getState()).toBe('disconnected');
    expect(manager.getSocksProxy()).toBeNull();
  });
});
