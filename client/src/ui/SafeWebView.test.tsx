/**
 * SafeWebView — component tests for the Tor browser security boundary (client/src/ui/SafeWebView.tsx).
 *
 * SafeWebView is the app's only path for opening an arbitrary third-party URL, so these tests focus
 * on the invariants its own header comment promises:
 *   - full-page rendering NEVER happens until the WebView is proven routed through Tor's local
 *     HTTP-tunnel proxy (never a bare address, never a silent clearnet fallback);
 *   - when the Tor proxy can't be confirmed ready, the client drops to the leak-free reader-mode
 *     fallback instead of ever rendering the live page;
 *   - the live WebView's own navigation policy (onShouldStartLoadWithRequest) allows only http(s)
 *     and rejects every other scheme (javascript:, file:, intent:, data:, content:, about:);
 *   - the WebView is hardened against local-file / cross-origin / persistent-cookie leaks;
 *   - the Tor proxy is torn down (never left dangling) when the browser is closed.
 *
 * `SafeWebViewBody` itself isn't exported — it's only reachable through the always-mounted
 * `<SafeLinkHost/>` + `openSafeLink()`, exactly as the real app wires it (App.tsx mounts one host;
 * every "open link" call goes through `openSafeLink`).
 */
import 'react-native';
import React from 'react';
import {NativeModules, Platform} from 'react-native';
import renderer, {act} from 'react-test-renderer';

// The real mediaService binds to a live TorManager set up at app startup; here we control exactly
// what "Tor is/isn't available" looks like per test.
jest.mock('../media/mediaService', () => ({getMediaService: jest.fn()}));

import {getMediaService} from '../media/mediaService';
import {SafeLinkHost} from './SafeWebView';
import {openSafeLink} from './safeLink';
import {setLastUsedAtRuntime} from '../browser/browserSession';

const mockGetMediaService = getMediaService as jest.Mock;

// The first test in this file pays a one-time cold Babel/transform cost for react-native +
// react-test-renderer that can exceed Jest's default 5s per-test timeout on a cold cache; bump it
// so that cost never flakes the suite (it does not affect how quickly a real failure is reported).
jest.setTimeout(20000);

/** Concatenated text under a node (react-test-renderer), numbers included (e.g. `{n}` interpolations). */
function textOf(node: renderer.ReactTestInstance): string {
  return node
    .findAll(() => true)
    .flatMap(n => (Array.isArray(n.children) ? n.children : []))
    .filter((c: any): c is string | number => typeof c === 'string' || typeof c === 'number')
    .map(String)
    .join('');
}

function pressables(tree: renderer.ReactTestRenderer): renderer.ReactTestInstance[] {
  return tree.root.findAll(n => typeof n.props?.onPress === 'function');
}

/** Press the (sole) pressable whose flattened text exactly equals `label`. Throws if not found. */
function press(tree: renderer.ReactTestRenderer, label: string): void {
  const match = pressables(tree).find(n => textOf(n).trim() === label);
  if (!match) throw new Error(`no pressable labelled "${label}"`);
  act(() => {
    match.props.onPress();
  });
}

/** The rendered WebView, identified by its unique onShouldStartLoadWithRequest prop — or undefined
 * when the live page hasn't (yet) mounted (reader-mode, or still routing through Tor). */
function findWebView(tree: renderer.ReactTestRenderer): renderer.ReactTestInstance | undefined {
  return tree.root.findAll(n => typeof n.props?.onShouldStartLoadWithRequest === 'function')[0];
}

/** Flush the async proxy-setup / reader-fetch / Tor-browser-detect effects, inside `act`. */
async function flush(turns = 8): Promise<void> {
  for (let i = 0; i < turns; i++) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => {
      await Promise.resolve();
    });
  }
}

/** Open a URL. The ~1h browser memory window is primed fresh in beforeEach so this never falls
 * into the async wipe/rotate "rollover" branch — this suite is about the WebView's own security
 * policy, not the separate browser-window rollover logic. */
function open(url: string): void {
  act(() => {
    openSafeLink(url);
  });
}

describe('SafeWebView (via SafeLinkHost)', () => {
  beforeEach(() => {
    Platform.OS = 'ios';
    mockGetMediaService.mockReset();
    mockGetMediaService.mockReturnValue(null);
    delete (NativeModules as {StiqWebProxy?: unknown}).StiqWebProxy;
    setLastUsedAtRuntime(Date.now());
  });

  it('reader-mode (default/iOS) with no Tor service bound shows the safe offline error — never a live fetch', async () => {
    let tree: renderer.ReactTestRenderer | undefined;
    act(() => {
      tree = renderer.create(<SafeLinkHost />);
    });
    open('https://example.com');
    await flush();

    const text = textOf(tree!.root);
    expect(text).toContain('Connect Tor to open links');
    expect(text).toContain('reader');
    expect(findWebView(tree!)).toBeUndefined(); // never falls through to a live WebView

    act(() => {
      tree!.unmount();
    });
  });

  it('Android full-page mode falls back to reader-mode automatically when the Tor proxy is unavailable', async () => {
    Platform.OS = 'android';
    // No NativeModules.StiqWebProxy configured and no bound media service → httpTunnelPort is 0.
    let tree: renderer.ReactTestRenderer | undefined;
    act(() => {
      tree = renderer.create(<SafeLinkHost />);
    });
    open('https://example.com');
    await flush();

    const text = textOf(tree!.root);
    expect(text).toContain('reader'); // fell back — never labelled "full page"
    expect(text).toContain('Connect Tor to open links');
    expect(findWebView(tree!)).toBeUndefined();

    act(() => {
      tree!.unmount();
    });
  });

  it('never mounts the live WebView before the Tor proxy is confirmed ready', async () => {
    Platform.OS = 'android';
    NativeModules.StiqWebProxy = {
      setProxy: jest.fn(() => Promise.resolve(true)),
      clearProxy: jest.fn(() => Promise.resolve()),
    };
    mockGetMediaService.mockReturnValue({isConnected: () => true, httpTunnelPort: async () => 19050});

    let tree: renderer.ReactTestRenderer | undefined;
    act(() => {
      tree = renderer.create(<SafeLinkHost />);
    });
    open('https://example.com');

    // Synchronously right after opening — before the proxy-setup promise has resolved — the live
    // WebView must NOT be present; only the "routing through Tor" spinner may render.
    expect(findWebView(tree!)).toBeUndefined();
    expect(textOf(tree!.root)).toContain('Routing through Tor…');

    await flush();
    expect(findWebView(tree!)).toBeDefined();

    act(() => {
      tree!.unmount();
    });
  });

  describe('once the Tor proxy is confirmed ready (Android, full page)', () => {
    async function openReady(
      url = 'https://example.com',
    ): Promise<{tree: renderer.ReactTestRenderer; proxy: {setProxy: jest.Mock; clearProxy: jest.Mock}}> {
      Platform.OS = 'android';
      const proxy = {setProxy: jest.fn(() => Promise.resolve(true)), clearProxy: jest.fn(() => Promise.resolve())};
      NativeModules.StiqWebProxy = proxy;
      mockGetMediaService.mockReturnValue({isConnected: () => true, httpTunnelPort: async () => 19050});

      let tree: renderer.ReactTestRenderer | undefined;
      act(() => {
        tree = renderer.create(<SafeLinkHost />);
      });
      open(url);
      await flush();
      return {tree: tree!, proxy};
    }

    it("routes the WebView through Tor's local HTTP-tunnel port, never a bare/clearnet address", async () => {
      const {tree, proxy} = await openReady();
      expect(proxy.setProxy).toHaveBeenCalledWith('127.0.0.1', 19050);
      act(() => {
        tree.unmount();
      });
    });

    it('allows only http/https navigations and blocks every other scheme (onShouldStartLoadWithRequest)', async () => {
      const {tree} = await openReady();
      const webview = findWebView(tree)!;
      const allow = webview.props.onShouldStartLoadWithRequest as (req: {url: string}) => boolean;

      expect(allow({url: 'https://example.com/page'})).toBe(true);
      expect(allow({url: 'http://example.com/page'})).toBe(true);
      expect(allow({url: 'HTTPS://EXAMPLE.COM'})).toBe(true); // scheme match is case-insensitive

      const unsafe = [
        'javascript:alert(document.cookie)',
        'file:///etc/passwd',
        'intent://evil#Intent;scheme=https;end',
        'data:text/html,<script>alert(1)</script>',
        'content://com.evil/x',
        'about:blank',
        'ftp://example.com/x',
      ];
      for (const url of unsafe) {
        expect(allow({url})).toBe(false);
      }

      act(() => {
        tree.unmount();
      });
    });

    it('hardens the WebView against local-file, cross-origin, and persistent-cookie leaks', async () => {
      const {tree} = await openReady();
      const webview = findWebView(tree)!;
      expect(webview.props.allowFileAccess).toBe(false);
      expect(webview.props.allowFileAccessFromFileURLs).toBe(false);
      expect(webview.props.allowUniversalAccessFromFileURLs).toBe(false);
      expect(webview.props.geolocationEnabled).toBe(false);
      expect(webview.props.thirdPartyCookiesEnabled).toBe(false);
      expect(webview.props.sharedCookiesEnabled).toBe(false);
      expect(webview.props.cacheEnabled).toBe(false);
      expect(webview.props.originWhitelist).toEqual(['https://*', 'http://*']);
      act(() => {
        tree.unmount();
      });
    });

    it('closing the browser clears the Tor proxy — never left dangling for the next screen', async () => {
      const {tree, proxy} = await openReady();
      press(tree, '✕');
      await flush();
      expect(proxy.clearProxy).toHaveBeenCalled();
      act(() => {
        tree.unmount();
      });
    });
  });
});
