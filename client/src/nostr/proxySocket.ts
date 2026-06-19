import type {RelaySocket} from './socket';

/** Wraps the standard RN WebSocket to match the RelaySocket interface. */
function wrapWebSocket(url: string): RelaySocket {
  const ws = new WebSocket(url);
  return {
    send: (data: string) => ws.send(data),
    onMessage: (cb: (data: string) => void) => {
      ws.onmessage = (e) => cb(typeof e.data === 'string' ? e.data : String(e.data));
    },
    onOpen: (cb: () => void) => {
      ws.onopen = () => cb();
    },
    onClose: (cb: () => void) => {
      ws.onclose = () => cb();
    },
    close: () => ws.close(),
  };
}

/**
 * Build a relay socket connected via the blind proxy over standard WSS.
 */
export function createProxyRelaySocket(proxyUrl: string): RelaySocket {
  if (!proxyUrl.startsWith('wss://') && !proxyUrl.startsWith('ws://')) {
    throw new Error(`refusing non-websocket proxy URL: ${proxyUrl}`);
  }
  return wrapWebSocket(proxyUrl);
}
