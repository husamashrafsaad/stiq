/**
 * SafeWebView — open a link without leaking the reader's IP (PLAN.md §3.2).
 *
 * PRIMARY (Android): the live full page, loaded through Tor's HTTPTunnelPort via the native
 * StiqWebProxy, JS ON so real sites work. The WebView is still hardened — no file access, only
 * http(s) navigations, generic UA — and the proxy has NO clearnet fallback, so if Tor is down the
 * page can't silently leak; it drops to reader-mode instead. (Fingerprinting is accepted as the
 * cost of full rendering; the IP stays behind Tor.)
 *
 * FALLBACK: reader-mode. The page is fetched ONCE over Tor (MediaService.readPage) and only its
 * extracted text + title are shown — no live page, no subresource requests, no scripts. This is the
 * AUTOMATIC fallback when the proxy is unavailable, and the ONLY mode on iOS (WKWebView can't be
 * SOCKS-proxied). There is no manual reader toggle.
 *
 * MEMORY: cookies/logins persist across opens for a short window (~1h, browserSession) so a site
 * stays logged in; at rollover (or the manual ⟳ button) on-device data is wiped and the Tor exit
 * identity rotated. Within a window the visits share one exit; across windows they don't.
 *
 * HAND-OFF: "Open in my browser" steers to Tor Browser. An installed Tor browser is used directly
 * (stays over Tor); a chosen non-Tor default turns the button red and warns it leaves Tor before
 * opening; with nothing set, a sheet offers to install Tor Browser or pick one in Settings.
 *
 * The nav bar always shows the TRUE final destination (after redirects) and whether it stays inside
 * Tor (onion), plus a punycode/lookalike-domain warning.
 */
import React, {useCallback, useEffect, useRef, useState} from 'react';
import {
  ActivityIndicator,
  Linking,
  Modal,
  NativeModules,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {WebView, type WebViewProps} from 'react-native-webview';
import {colors, radius, space, type as typeScale, weight} from './theme';
import {getMediaService} from '../media/mediaService';
import type {ReadableArticle} from '../reader/readerMode';
import {classifyUrl, detectHomograph, prettyDomain} from '../util/url';
import {log} from '../util/log';
import {ALLOW_FULL_PAGE_WEBVIEW, READER_MODE_DEFAULT} from '../config';
import {getVaultSession, getVaultServices} from '../vault/vaultService';
import {buildAutofillJs, CAPTURE_JS, parseCaptureMessage, type CapturedCredential} from '../vault/autofill';
import {getLinkChecker} from '../safebrowsing/service';
import type {ThreatVerdict} from '../safebrowsing/check';
import {registerSafeLinkHost} from './safeLink';
import {getPreferredBrowser} from '../browser/browserSettings';
import {noteBrowserOpen, resetBrowserWindow} from '../browser/browserSession';
import {
  installedTorBrowser,
  openInBrowser,
  clearBrowsingData,
  rotateBrowserIdentity,
} from '../browser/browserData';

interface WebProxyNative {
  setProxy(host: string, port: number): Promise<boolean>;
  clearProxy(): Promise<void>;
}

// react-native-webview types WebView as a plain FunctionComponent (no ref), but at runtime it
// forwards a ref exposing injectJavaScript + reload. Re-type it so we can drive both imperatively.
interface WebViewHandle {
  injectJavaScript(js: string): void;
  reload(): void;
}
const RefWebView = WebView as unknown as React.ForwardRefExoticComponent<
  WebViewProps & React.RefAttributes<WebViewHandle>
>;
function webProxy(): WebProxyNative | undefined {
  return (NativeModules as {StiqWebProxy?: WebProxyNative}).StiqWebProxy;
}

/**
 * Neutralize WebRTC BEFORE any page script runs (audit #9/#11). RTCPeerConnection ICE/STUN gathers
 * candidates over UDP via the OS network stack, which the WebView's HTTP(S) Tor proxy does NOT cover
 * — with no getUserMedia permission a page could read the device's real public/LAN IP and exfiltrate
 * it, deanonymizing the reader despite Tor. We remove the RTC constructors and getUserMedia and pin
 * them non-configurable so page scripts can't restore them. Injected via
 * injectedJavaScriptBeforeContentLoaded (before page JS), unlike CAPTURE_JS which runs after load —
 * too late to matter here (Tor Browser disables media.peerconnection for exactly this reason).
 */
const WEBRTC_BLOCK_JS = `(function(){try{
  var names=['RTCPeerConnection','webkitRTCPeerConnection','mozRTCPeerConnection','RTCDataChannel','webkitRTCDataChannel','RTCSessionDescription','RTCIceCandidate'];
  names.forEach(function(n){try{Object.defineProperty(window,n,{configurable:false,get:function(){return undefined;},set:function(){}});}catch(e){try{window[n]=undefined;}catch(_e){}}});
  try{Object.defineProperty(navigator,'mediaDevices',{configurable:false,get:function(){return undefined;}});}catch(e){}
  try{navigator.getUserMedia=undefined;}catch(e){}
  try{navigator.webkitGetUserMedia=undefined;}catch(e){}
  try{navigator.mozGetUserMedia=undefined;}catch(e){}
}catch(e){}})();true;`;

/**
 * Loopback / private / link-local host? Web content must never reach device-local services — the
 * bundled Tor's SOCKS/control/HTTP-tunnel ports, or any other app's localhost server — because the
 * WebView's Tor proxy bypasses loopback, so such a navigation would go DIRECT, escaping Tor and
 * enabling local port-scanning / CSRF (audit #24). A page never legitimately needs these hosts.
 */
function isLocalOrPrivateHost(host: string): boolean {
  let h = host.toLowerCase();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1); // unwrap an IPv6 literal
  if (h === 'localhost' || h.endsWith('.localhost')) return true;
  if (h.includes(':')) {
    // IPv6 literal
    if (h === '::1' || h === '::') return true; // loopback / unspecified
    if (h.startsWith('fe80:')) return true; // link-local
    if (h.startsWith('fc') || h.startsWith('fd')) return true; // unique-local fc00::/7
    if (h.startsWith('::ffff:')) return isLocalOrPrivateHost(h.slice(7)); // IPv4-mapped
    return false;
  }
  if (h === '0.0.0.0') return true;
  if (h.startsWith('127.')) return true; // 127.0.0.0/8 loopback
  if (h.startsWith('10.')) return true; // 10.0.0.0/8 (RFC1918)
  if (h.startsWith('192.168.')) return true; // 192.168.0.0/16 (RFC1918)
  if (h.startsWith('169.254.')) return true; // link-local
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true; // 172.16.0.0/12 (RFC1918)
  return false;
}

export interface SafeWebViewProps {
  url: string;
  onClose: () => void;
}

type Mode = 'reader' | 'fullpage';
type ReaderState =
  | {phase: 'loading'}
  | {phase: 'ready'; article: ReadableArticle; finalUrl: string}
  | {phase: 'error'; reason: string};

function SafeWebViewBody({url, onClose}: SafeWebViewProps): React.JSX.Element {
  // Full page over Tor is the primary renderer; reader-mode is the fallback (and the only iOS
  // mode). READER_MODE_DEFAULT forces reader-only when set.
  const [mode, setMode] = useState<Mode>(() =>
    !READER_MODE_DEFAULT &&
    Platform.OS === 'android' &&
    ALLOW_FULL_PAGE_WEBVIEW &&
    classifyUrl(url).kind !== 'invalid'
      ? 'fullpage'
      : 'reader',
  );
  const [reader, setReader] = useState<ReaderState>({phase: 'loading'});
  const [proxyReady, setProxyReady] = useState(false);
  // Spinner over the WebView while the page itself is loading (distinct from the Tor-routing spinner).
  const [webLoading, setWebLoading] = useState(true);
  const [finalUrl, setFinalUrl] = useState(url);
  // External hand-off overlay: 'warn' = leaving-Tor confirm (a non-Tor default is set); 'choose' =
  // no browser chosen yet (install Tor / pick one in Settings). Null = no overlay.
  const [handoff, setHandoff] = useState<null | 'warn' | 'choose'>(null);
  const [showOtherTor, setShowOtherTor] = useState(false);

  // Password-vault autofill + Safe Browsing state.
  const webRef = useRef<WebViewHandle>(null);
  const hasVault = getVaultSession() !== null;
  const [navHost, setNavHost] = useState(() => classifyUrl(url).host);
  const [pendingSave, setPendingSave] = useState<CapturedCredential | null>(null);
  const [fillMsg, setFillMsg] = useState('');
  const [verdict, setVerdict] = useState<ThreatVerdict | null>(null);
  const [threatDismissed, setThreatDismissed] = useState(false);
  // External browser resolution: an installed Tor browser (forced default, always wins) and/or the
  // user's chosen non-Tor default from Settings.
  const [torBrowserPkg, setTorBrowserPkg] = useState<string | null>(null);
  const preferredPkg = getPreferredBrowser();

  const info = classifyUrl(finalUrl);
  const homograph = detectHomograph(info.host);

  // Reader-mode fetch over Tor.
  useEffect(() => {
    if (mode !== 'reader') {
      return;
    }
    let cancelled = false;
    const service = getMediaService();
    if (!service) {
      setReader({phase: 'error', reason: 'Connect Tor to open links'});
      return;
    }
    if (!service.isConnected()) {
      setReader({phase: 'error', reason: 'Offline — links open over Tor only'});
      return;
    }
    setReader({phase: 'loading'});
    service
      .readPage(url)
      .then(res => {
        if (cancelled) {
          return;
        }
        setFinalUrl(res.finalUrl);
        setReader({phase: 'ready', article: res.article, finalUrl: res.finalUrl});
      })
      .catch(e => {
        if (!cancelled) {
          setReader({phase: 'error', reason: e instanceof Error ? e.message : 'failed to load'});
        }
      });
    return () => {
      cancelled = true;
    };
  }, [mode, url]);

  // Full-page: route the WebView through Tor before mounting it; clear on teardown.
  useEffect(() => {
    if (mode !== 'fullpage') {
      return;
    }
    let active = true;
    const proxy = webProxy();
    const service = getMediaService();
    (async () => {
      try {
        const port = (await service?.httpTunnelPort()) ?? 0;
        log.info('safelink', 'httpTunnelPort', port);
        if (!proxy || port <= 0) {
          throw new Error('Tor HTTP proxy unavailable');
        }
        await proxy.setProxy('127.0.0.1', port);
        if (active) {
          setProxyReady(true);
        }
      } catch (e) {
        log.info('safelink', 'proxy setup failed → reader fallback', String(e));
        if (active) {
          setMode('reader'); // fall back to the leak-free path
        }
      }
    })();
    return () => {
      active = false;
      setProxyReady(false);
      proxy?.clearProxy().catch(() => undefined);
    };
  }, [mode]);

  // Reputation check (relay-proxied Safe Browsing); fail-open. Keyed on the COMMITTED origin
  // (finalUrl host/scheme), not just the initial `url`, so a server redirect or in-page navigation to
  // a new origin is re-checked and re-blocked (audit #23) instead of showing the original url's
  // verdict for a page that has since navigated elsewhere.
  useEffect(() => {
    let live = true;
    const checker = getLinkChecker();
    if (!checker) return;
    setThreatDismissed(false); // new origin — re-evaluate rather than carrying a prior "Open anyway"
    void checker(finalUrl)
      .then(v => {
        if (live) setVerdict(v);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [finalUrl]);

  // Detect an installed Tor browser so the hand-off can open there directly (stays over Tor).
  useEffect(() => {
    let live = true;
    void installedTorBrowser().then(id => {
      if (live) setTorBrowserPkg(id);
    });
    return () => {
      live = false;
    };
  }, []);

  const close = (): void => {
    webProxy()?.clearProxy().catch(() => undefined);
    onClose();
  };

  // Manual reset: wipe on-device browsing data, rotate the Tor exit identity, restart the memory
  // window, and reload the page fresh. Same effect as the automatic ~1h rollover, on demand.
  const newIdentity = async (): Promise<void> => {
    await clearBrowsingData();
    rotateBrowserIdentity();
    resetBrowserWindow(Date.now());
    setWebLoading(true);
    webRef.current?.reload();
  };

  // "Open in my browser" resolution. A Tor browser (if installed) always wins and opens directly. A
  // chosen non-Tor default routes through an explicit "leaving Tor" warning. Nothing set → the
  // choose sheet (install Tor / pick a browser in Settings).
  const openExternalPress = (): void => {
    if (torBrowserPkg) {
      void openInBrowser(finalUrl, torBrowserPkg);
    } else if (preferredPkg) {
      setHandoff('warn');
    } else {
      setHandoff('choose');
    }
  };
  const confirmNonTor = (): void => {
    setHandoff(null);
    if (preferredPkg) void openInBrowser(finalUrl, preferredPkg);
  };
  const installTorBrowser = (): void => {
    setHandoff(null);
    void Linking.openURL('market://details?id=org.torproject.torbrowser').catch(() =>
      Linking.openURL('https://www.torproject.org/download/').catch(() => undefined),
    );
  };
  const installTorAlpha = (): void => {
    setHandoff(null);
    void Linking.openURL('market://details?id=org.torproject.torbrowser_alpha').catch(() =>
      Linking.openURL('https://www.torproject.org/download/alpha/').catch(() => undefined),
    );
  };

  // Autofill a saved login if the vault is already unlocked (no prompt).
  const tryAutofill = useCallback((host: string): void => {
    const session = getVaultSession();
    if (!session || !session.isUnlocked()) return;
    const cred = session.match(host);
    if (cred) {
      webRef.current?.injectJavaScript(buildAutofillJs(cred.username, cred.password));
    }
  }, []);

  // Track the TRUE committed top-frame destination so the nav-bar domain pill, the onion/homograph
  // banners, and the Safe Browsing check all follow redirects / in-page navigation instead of being
  // pinned to the initial url (audit #23). Only accept http(s) — an app-scheme redirect is not a
  // page origin. Drives finalUrl (banners + reputation) and navHost (autofill/save binding).
  const applyCommittedUrl = useCallback((u?: string): void => {
    if (!u || !/^https?:\/\//i.test(u)) return;
    setFinalUrl(u);
    const host = classifyUrl(u).host;
    if (host) setNavHost(host);
  }, []);

  const handleLoadEnd = (e: {nativeEvent: {url?: string}}): void => {
    setWebLoading(false);
    applyCommittedUrl(e.nativeEvent.url);
    const host = classifyUrl(e.nativeEvent.url ?? finalUrl).host || navHost;
    tryAutofill(host);
  };

  // Fires on every committed main-frame navigation (redirects, back/forward, in-page) — the earliest
  // point the trust chrome can be updated to the real destination.
  const handleNavStateChange = (nav: {url?: string}): void => {
    applyCommittedUrl(nav.url);
  };

  // 🔑 Fill: unlock via biometric if needed, then inject the matching credential.
  const handleFill = async (): Promise<void> => {
    const session = getVaultSession();
    if (!session) return;
    setFillMsg('');
    if (!session.isUnlocked()) {
      const r = await session.unlockWithBiometric();
      if (r !== 'unlocked') {
        setFillMsg('Unlock the vault in Settings → Passwords');
        return;
      }
    }
    const cred = session.match(navHost);
    if (!cred) {
      setFillMsg('No saved login for this site');
      return;
    }
    webRef.current?.injectJavaScript(buildAutofillJs(cred.username, cred.password));
  };

  const handleMessage = (e: {nativeEvent: {data: string}}): void => {
    const cred = parseCaptureMessage(e.nativeEvent.data);
    if (!cred) return;
    // Bind the save to the app-VERIFIED top-frame host, NOT the page-supplied `cred.host` (audit
    // #52). An untrusted page can postMessage an arbitrary {host} (or plant a hidden password field)
    // to poison/overwrite a vault entry for a DIFFERENT site (e.g. instagram.com) with an
    // attacker-known password, which later autofills. Keying to the real navigation host defeats
    // that; the confirm sheet then also shows the verified host, not the page's claim.
    const verifiedHost = navHost || classifyUrl(finalUrl).host;
    if (!verifiedHost) return; // no verified origin yet — refuse to offer a save
    setPendingSave({...cred, host: verifiedHost});
  };

  const handleSave = async (): Promise<void> => {
    const cred = pendingSave;
    setPendingSave(null);
    const services = getVaultServices();
    if (cred && services) {
      await services.vault.upsert({
        host: cred.host,
        username: cred.username,
        password: cred.password,
        savedAt: Date.now(),
      });
    }
  };

  return (
    <View style={s.container}>
      {/* Nav bar */}
      <View style={s.navBar}>
        <Pressable style={s.closeBtn} onPress={close} hitSlop={8}>
          <Text style={s.closeText}>✕</Text>
        </Pressable>
        <View style={s.domainPill}>
          <Text style={s.domainText} numberOfLines={1}>
            {info.kind === 'onion' ? '🧅' : info.secure ? '🔒' : '🌐'} {prettyDomain(finalUrl)}
          </Text>
          <Text style={s.modeText}>{mode === 'reader' ? 'reader' : 'full page'}</Text>
        </View>
        {mode === 'fullpage' ? (
          <Pressable style={s.closeBtn} onPress={() => void newIdentity()} hitSlop={8}>
            <Text style={s.closeText}>⟳</Text>
          </Pressable>
        ) : (
          <View style={s.navSpacer} />
        )}
      </View>

      {/* Only warn about a spoofable lookalike (punycode/IDN) domain — the routine clearnet banner
          was removed. Onion destinations still get a positive "stays inside Tor" note. */}
      {homograph.suspicious && (
        <Text style={s.warnBanner}>⚠ Lookalike domain — this may impersonate another site</Text>
      )}
      {info.kind === 'onion' && <Text style={s.onionBanner}>Stays inside Tor (onion service)</Text>}

      {/* Body */}
      {mode === 'reader' ? (
        <ReaderBody state={reader} />
      ) : proxyReady ? (
        <View style={s.webview}>
          <RefWebView
            ref={webRef}
            // The initial target only — NOT finalUrl. finalUrl tracks the committed destination for
            // the trust chrome (audit #23); driving `source` from it would reload the WebView on every
            // navigation. The host remounts this body per open (keyed by url), so `url` is stable.
            source={{uri: url}}
            cacheEnabled={false}
            cacheMode="LOAD_NO_CACHE"
            javaScriptEnabled
            domStorageEnabled
            thirdPartyCookiesEnabled={false}
            sharedCookiesEnabled={false}
            allowFileAccess={false}
            allowFileAccessFromFileURLs={false}
            allowUniversalAccessFromFileURLs={false}
            geolocationEnabled={false}
            mediaPlaybackRequiresUserAction
            // Deny getUserMedia/camera/mic prompts outright (defense-in-depth for the WebRTC block).
            mediaCapturePermissionGrantType="deny"
            originWhitelist={['https://*', 'http://*']}
            setSupportMultipleWindows={false}
            userAgent="Mozilla/5.0 (Windows NT 10.0; rv:128.0) Gecko/20100101 Firefox/128.0"
            // Kill WebRTC before any page script runs, in every frame (iframes can gather ICE too).
            injectedJavaScriptBeforeContentLoaded={WEBRTC_BLOCK_JS}
            injectedJavaScriptBeforeContentLoadedForMainFrameOnly={false}
            onShouldStartLoadWithRequest={(req: {url: string}) =>
              /^https?:\/\//i.test(req.url) && !isLocalOrPrivateHost(classifyUrl(req.url).host)
            }
            injectedJavaScript={CAPTURE_JS}
            onMessage={handleMessage}
            onNavigationStateChange={handleNavStateChange}
            onLoadStart={() => setWebLoading(true)}
            onLoadEnd={handleLoadEnd}
            style={s.webview}
          />
          {webLoading && (
            <View style={s.loadingOverlay}>
              <ActivityIndicator color={colors.accent} size="large" />
              <Text style={s.hint}>Loading…</Text>
            </View>
          )}
        </View>
      ) : (
        <View style={s.center}>
          <ActivityIndicator color={colors.accent} size="large" />
          <Text style={s.hint}>Routing through Tor…</Text>
        </View>
      )}

      {/* Reputation interstitial: Safe Browsing flagged this destination. */}
      {verdict?.flagged && !threatDismissed && (
        <View style={s.threatOverlay}>
          <View style={s.threatCard}>
            <Text style={s.threatTitle}>⚠ Dangerous site</Text>
            <Text style={s.confirmBody}>
              Safe Browsing flagged <Text style={s.confirmHost}>{prettyDomain(finalUrl)}</Text> as{' '}
              {verdict.threatTypes.join(', ').toLowerCase().replace(/_/g, ' ') || 'a threat'}. We
              strongly recommend going back.
            </Text>
            <View style={s.confirmActions}>
              <Pressable style={s.confirmStay} onPress={close}>
                <Text style={s.confirmStayText}>Go back</Text>
              </Pressable>
              <Pressable style={s.confirmGo} onPress={() => setThreatDismissed(true)}>
                <Text style={s.confirmGoText}>Open anyway</Text>
              </Pressable>
            </View>
          </View>
        </View>
      )}

      {fillMsg ? <Text style={s.fillMsg}>{fillMsg}</Text> : null}

      {/* Action bar: fill a saved login + external hand-off. The hand-off button turns red when the
          chosen default is a non-Tor browser (tapping it warns you're leaving Tor). */}
      <View style={s.actionBar}>
        {hasVault && mode === 'fullpage' && (
          <Pressable style={s.actionBtn} onPress={() => void handleFill()}>
            <Text style={s.actionText}>🔑 Fill</Text>
          </Pressable>
        )}
        <Pressable
          style={[s.actionBtn, !torBrowserPkg && preferredPkg ? s.actionBtnDanger : null]}
          onPress={openExternalPress}>
          <Text style={[s.actionText, !torBrowserPkg && preferredPkg ? s.actionTextDanger : null]}>
            Open in my browser
          </Text>
        </Pressable>
      </View>

      {/* Offer to save a login captured from a submitted form. An absolute-fill overlay (NOT a
          nested Modal — Android drops a Modal nested inside SafeWebView's own Modal). */}
      {pendingSave && (
        <View style={s.sheetOverlay}>
          <View style={s.confirmCard}>
            <Text style={s.confirmTitle}>Save this login?</Text>
            <Text style={s.confirmBody}>
              Save the login for <Text style={s.confirmHost}>{pendingSave.host}</Text>
              {pendingSave.username ? ` (${pendingSave.username})` : ''} to your encrypted vault? It
              unlocks with your fingerprint; the duress PIN shows an empty decoy instead.
            </Text>
            <View style={s.confirmActions}>
              <Pressable style={s.confirmGo} onPress={() => setPendingSave(null)}>
                <Text style={s.confirmGoText}>Not now</Text>
              </Pressable>
              <Pressable style={s.confirmStay} onPress={() => void handleSave()}>
                <Text style={s.confirmStayText}>Save</Text>
              </Pressable>
            </View>
          </View>
        </View>
      )}

      {/* Leaving-Tor confirmation — shown when a NON-Tor default browser is set. */}
      {handoff === 'warn' && (
        <View style={s.sheetOverlay}>
          <View style={s.confirmCard}>
            <Text style={s.confirmTitle}>Leave Tor?</Text>
            <Text style={s.confirmBody}>
              Opening <Text style={s.confirmHost}>{prettyDomain(finalUrl)}</Text> in your chosen
              browser leaves Tor — the site will see your real IP address.
            </Text>
            <View style={s.confirmActions}>
              <Pressable style={s.confirmGo} onPress={() => setHandoff(null)}>
                <Text style={s.confirmGoText}>Stay in stiq</Text>
              </Pressable>
              <Pressable style={[s.confirmStay, s.confirmStayDanger]} onPress={confirmNonTor}>
                <Text style={s.confirmStayText}>Leave Tor</Text>
              </Pressable>
            </View>
          </View>
        </View>
      )}

      {/* No external browser chosen yet — steer to Tor Browser; offer other Tor browsers + Settings. */}
      {handoff === 'choose' && (
        <View style={s.sheetOverlay}>
          <View style={s.confirmCard}>
            <Text style={s.confirmTitle}>Open outside stiq</Text>
            <Text style={s.confirmBody}>
              Install Tor Browser to open links without leaving Tor — your real IP stays hidden.
            </Text>

            <Pressable style={[s.extBtn, s.extBtnRec]} onPress={installTorBrowser}>
              <Text style={s.extBtnTitle}>🧅 Install Tor Browser</Text>
              <Text style={s.extBtnSub}>Recommended — keeps every visit anonymous over Tor.</Text>
            </Pressable>

            <Pressable style={s.extToggle} onPress={() => setShowOtherTor(v => !v)}>
              <Text style={s.extToggleText}>{showOtherTor ? '▾' : '▸'} Other Tor browsers</Text>
            </Pressable>
            {showOtherTor && (
              <Pressable style={s.extBtn} onPress={installTorAlpha}>
                <Text style={s.extBtnTitle}>🧅 Tor Browser (Alpha)</Text>
                <Text style={s.extBtnSub}>The alpha channel of Tor Browser for Android.</Text>
              </Pressable>
            )}

            <Pressable style={s.extBtn} onPress={() => { setHandoff(null); close(); }}>
              <Text style={s.extBtnTitle}>Choose a browser in Settings</Text>
              <Text style={s.extBtnSub}>Settings → Browser. Non-Tor browsers leave Tor.</Text>
            </Pressable>

            <Pressable style={[s.confirmStay, s.extCancel]} onPress={() => setHandoff(null)}>
              <Text style={s.confirmStayText}>Stay in stiq</Text>
            </Pressable>
          </View>
        </View>
      )}
    </View>
  );
}

function ReaderBody({state}: {state: ReaderState}): React.JSX.Element {
  if (state.phase === 'loading') {
    return (
      <View style={s.center}>
        <ActivityIndicator color={colors.accent} size="large" />
        <Text style={s.hint}>Fetching over Tor…</Text>
      </View>
    );
  }
  if (state.phase === 'error') {
    return (
      <View style={s.center}>
        <Text style={s.errorText}>{state.reason}</Text>
      </View>
    );
  }
  const {article} = state;
  return (
    <ScrollView style={s.reader} contentContainerStyle={s.readerContent}>
      {article.title ? <Text style={s.title}>{article.title}</Text> : null}
      {article.siteName ? <Text style={s.siteName}>{article.siteName}</Text> : null}
      {article.paragraphs.length === 0 ? (
        <Text style={s.body}>No readable text found on this page.</Text>
      ) : (
        article.paragraphs.map((p, i) => (
          <Text key={i} style={s.body}>
            {p}
          </Text>
        ))
      )}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  container: {flex: 1, backgroundColor: colors.bg},
  navBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    backgroundColor: colors.surface,
    gap: space.sm,
  },
  closeBtn: {width: 32, height: 32, alignItems: 'center', justifyContent: 'center'},
  closeText: {color: colors.textSecondary, fontSize: 18, lineHeight: 32, textAlign: 'center', textAlignVertical: 'center'},
  domainPill: {
    flex: 1,
    backgroundColor: colors.surfaceAlt,
    borderRadius: radius.pill,
    paddingHorizontal: space.md,
    paddingVertical: 5,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  domainText: {flexShrink: 1, color: colors.textSecondary, fontSize: typeScale.caption, fontWeight: weight.medium},
  modeText: {color: colors.textMuted, fontSize: typeScale.micro, marginLeft: space.sm},
  navSpacer: {width: 32},
  warnBanner: {
    backgroundColor: '#3a2a00',
    color: '#ffd479',
    fontSize: typeScale.micro,
    textAlign: 'center',
    paddingVertical: 4,
  },
  onionBanner: {
    backgroundColor: '#06281b',
    color: '#7fe3b0',
    fontSize: typeScale.micro,
    textAlign: 'center',
    paddingVertical: 4,
  },
  webview: {flex: 1, backgroundColor: colors.bg},
  center: {flex: 1, alignItems: 'center', justifyContent: 'center', gap: space.sm, padding: space.lg},
  hint: {color: colors.textSecondary, fontSize: typeScale.caption},
  errorText: {color: colors.textSecondary, fontSize: typeScale.body, textAlign: 'center'},
  reader: {flex: 1},
  readerContent: {padding: space.lg, gap: space.md},
  title: {fontSize: typeScale.heading, fontWeight: weight.bold, color: colors.textPrimary},
  siteName: {fontSize: typeScale.caption, color: colors.textMuted},
  body: {fontSize: typeScale.body, color: colors.textPrimary, lineHeight: 22},
  actionBar: {
    flexDirection: 'row',
    gap: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    backgroundColor: colors.surface,
  },
  actionBtn: {
    flex: 1,
    borderRadius: radius.pill,
    paddingVertical: 12,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: colors.border,
  },
  actionText: {color: colors.textPrimary, fontSize: typeScale.caption, fontWeight: weight.semibold, textAlign: 'center'},

  confirmBackdrop: {flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', alignItems: 'center', justifyContent: 'center', padding: space.lg},
  confirmCard: {width: '100%', maxWidth: 360, backgroundColor: colors.surface, borderRadius: radius.lg, padding: space.lg, borderWidth: 1, borderColor: colors.border},
  confirmTitle: {color: colors.textPrimary, fontSize: typeScale.heading, fontWeight: weight.bold, marginBottom: space.sm},
  confirmBody: {color: colors.textSecondary, fontSize: typeScale.body, lineHeight: 21},
  confirmEmph: {color: colors.warning, fontWeight: weight.bold},
  confirmHost: {color: colors.textPrimary, fontWeight: weight.semibold},
  confirmActions: {flexDirection: 'row', gap: space.sm, marginTop: space.lg},
  confirmStay: {flex: 1, borderRadius: radius.pill, paddingVertical: 12, alignItems: 'center', backgroundColor: colors.accent},
  confirmStayText: {color: colors.onAccent, fontSize: typeScale.caption, fontWeight: weight.bold},
  confirmGo: {flex: 1, borderRadius: radius.pill, paddingVertical: 12, alignItems: 'center', backgroundColor: colors.surfaceAlt, borderWidth: 1, borderColor: colors.border},
  confirmGoText: {color: colors.textSecondary, fontSize: typeScale.caption, fontWeight: weight.semibold},

  fillMsg: {textAlign: 'center', color: colors.textMuted, fontSize: typeScale.caption, paddingVertical: 4},
  threatOverlay: {...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.82)', alignItems: 'center', justifyContent: 'center', padding: space.lg, zIndex: 10},
  threatCard: {width: '100%', maxWidth: 360, backgroundColor: colors.surface, borderRadius: radius.lg, padding: space.lg, borderWidth: 1, borderColor: colors.danger},
  threatTitle: {color: colors.danger, fontSize: typeScale.heading, fontWeight: weight.bold, marginBottom: space.sm},

  // In-SafeWebView sheets are absolute-fill overlays (NOT nested Modals — Android drops a Modal
  // nested inside SafeWebView's own Modal).
  sheetOverlay: {...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.6)', alignItems: 'center', justifyContent: 'center', padding: space.lg, zIndex: 20},
  extBtn: {borderRadius: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surfaceAlt, paddingVertical: 12, paddingHorizontal: 14, marginTop: space.sm},
  extBtnRec: {borderColor: colors.accent},
  extBtnTitle: {color: colors.textPrimary, fontSize: typeScale.body, fontWeight: weight.semibold},
  extBtnSub: {color: colors.textMuted, fontSize: typeScale.caption, marginTop: 2},
  extBtnWarn: {color: colors.warning},
  extCancel: {marginTop: space.md},
  extToggle: {paddingVertical: 8, paddingHorizontal: 4, marginTop: space.sm},
  extToggleText: {color: colors.textSecondary, fontSize: typeScale.caption, fontWeight: weight.semibold},
  loadingOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.sm,
    backgroundColor: colors.bg,
  },
  actionBtnDanger: {borderColor: colors.danger},
  actionTextDanger: {color: colors.danger},
  confirmStayDanger: {backgroundColor: colors.danger},
});

/**
 * Error boundary for the private-browser body, rendered INSIDE the always-mounted host Modal. If the
 * body throws during render (e.g. a service unbound at open time), this shows a visible, dismissible
 * error inside the Modal instead of a silent blank — so an open failure can never be invisible again.
 */
class SafeLinkErrorBoundary extends React.Component<
  {onClose: () => void; children: React.ReactNode},
  {message: string | null}
> {
  override state: {message: string | null} = {message: null};
  static getDerivedStateFromError(error: unknown): {message: string} {
    return {message: error instanceof Error ? error.message : 'Unknown error'};
  }
  override render(): React.ReactNode {
    if (this.state.message !== null) {
      return (
        <View style={s.container}>
          <View style={s.navBar}>
            <Pressable style={s.closeBtn} onPress={this.props.onClose} hitSlop={8}>
              <Text style={s.closeText}>✕</Text>
            </Pressable>
            <View style={s.domainPill}>
              <Text style={s.domainText} numberOfLines={1}>Couldn’t open link</Text>
            </View>
            <View style={s.navSpacer} />
          </View>
          <View style={s.center}>
            <Text style={s.errorText}>Something went wrong opening this link.</Text>
            <Text style={s.hint}>{this.state.message}</Text>
          </View>
        </View>
      );
    }
    return this.props.children;
  }
}

/**
 * The single app-root host for the private browser. Mounted once in App.tsx (a sibling of AppShell)
 * and driven by openSafeLink() from anywhere in the tree.
 *
 * CRITICAL (Android/Paper): the <Modal> is kept PERMANENTLY MOUNTED and only its `visible` prop (and
 * the heavyweight body) toggles. On the old RN architecture each <Modal> is a separate Android Dialog
 * window, and ReactModalHostView fires the native Dialog.show ONLY on a false→true `visible`
 * transition observed after the host view is attached. The previous `url ? <SafeWebView/> : null`
 * conditionally mounted the <Modal> element ALREADY visible, so that show was dropped — the Dialog was
 * created but never shown, which is why "Open link" silently did nothing. Mount-once-and-toggle is the
 * same shape RemovalSheet/BanSheet use, which presents reliably on this device. The body is keyed by
 * `url` so its Tor/reader/Safe-Browsing effects run exactly once per open and tear down on close.
 */
export function SafeLinkHost(): React.JSX.Element {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    // On each open, advance the ~1h browser memory window. When it has lapsed (rollover), wipe
    // on-device browsing data and rotate the Tor exit identity BEFORE the new WebView mounts, so a
    // fresh session starts clean. Within the window, cookies/logins are reused across opens.
    registerSafeLinkHost(u => {
      if (u != null && noteBrowserOpen(Date.now()).rollover) {
        void clearBrowsingData().finally(() => {
          rotateBrowserIdentity();
          setUrl(u);
        });
        return;
      }
      setUrl(u);
    });
    return () => registerSafeLinkHost(null);
  }, []);
  const close = (): void => setUrl(null);
  return (
    <Modal visible={url != null} animationType="slide" onRequestClose={close}>
      {url != null ? (
        <SafeLinkErrorBoundary onClose={close}>
          <SafeWebViewBody key={url} url={url} onClose={close} />
        </SafeLinkErrorBoundary>
      ) : null}
    </Modal>
  );
}
