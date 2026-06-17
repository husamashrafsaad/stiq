/**
 * Orbot backend — assumes Orbot is installed on the device with VPN mode active.
 *
 * Orbot routes ALL device traffic through Tor transparently at the OS level, so:
 *   - Standard React Native WebSocket connections work with .onion addresses.
 *   - No bundled Tor daemon or StiqSocket native module is required.
 *   - We immediately report "connected" so TorManager considers transport live.
 *
 * The socks field is Orbot's local proxy (9050) for code paths that need explicit
 * SOCKS5 config; in VPN mode it's effectively unused since the OS handles routing.
 */
import type {TorBackend} from './backend';
import type {TorBackendEvent} from './types';

export class OrbotBackend implements TorBackend {
  private listeners = new Set<(e: TorBackendEvent) => void>();

  async start(): Promise<void> {
    this.emit({kind: 'starting'});
    // Orbot VPN mode proxies all traffic transparently — report connected immediately.
    this.emit({kind: 'connected', socks: {host: '127.0.0.1', port: 9050}});
  }

  async stop(): Promise<void> {
    this.emit({kind: 'stopped'});
  }

  subscribe(listener: (e: TorBackendEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: TorBackendEvent): void {
    for (const l of this.listeners) {
      l(event);
    }
  }
}
