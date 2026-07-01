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
 * extracted text + title are shown — no live page, no subresource requests, no scripts. This is
 * the automatic fallback when the proxy is unavailable, and the ONLY mode on iOS (WKWebView can't
 * be SOCKS-proxied). The user can also switch to it manually.
 *
 * HAND-OFF: "Open in my browser" hands the link to the system browser — the ONE sanctioned
 * clearnet exit, behind an explicit warning that it leaves Tor and reveals the real IP. Vetting
 * the page here does NOT make that hand-off anonymous; the two are orthogonal, so the warning
 * names the IP-exposure consequence rather than implying "safe".
 *
 * The nav bar always shows the TRUE final destination (after redirects) and whether it stays
 * inside Tor (onion) or egresses via an exit node (clearnet), plus a punycode warning.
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
import {ALLOW_FULL_PAGE_WEBVIEW, READER_MODE_DEFAULT} from '../config';
import {getVaultSession, getVaultServices} from '../vault/vaultService';
import {buildAutofillJs, CAPTURE_JS, parseCaptureMessage, type CapturedCredential} from '../vault/autofill';
import {getLinkChecker} from '../safebrowsing/service';
import type {ThreatVerdict} from '../safebrowsing/check';

interface WebProxyNative {
  setProxy(host: string, port: number): Promise<boolean>;
  clearProxy(): Promise<void>;
}

// react-native-webview types WebView as a plain FunctionComponent (no ref), but at runtime it
// forwards a ref exposing injectJavaScript. Re-type it so we can drive autofill imperatively.
interface WebViewHandle {
  injectJavaScript(js: string): void;
}
const RefWebView = WebView as unknown as React.ForwardRefExoticComponent<
  WebViewProps & React.RefAttributes<WebViewHandle>
>;
function webProxy(): WebProxyNative | undefined {
  return (NativeModules as {StiqWebProxy?: WebProxyNative}).StiqWebProxy;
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

export function SafeWebView({url, onClose}: SafeWebViewProps): React.JSX.Element {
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
  const [finalUrl, setFinalUrl] = useState(url);
  // The clearnet hand-off confirmation (opening in the system browser leaves Tor).
  const [confirmExternal, setConfirmExternal] = useState(false);

  // Password-vault autofill + Safe Browsing state.
  const webRef = useRef<WebViewHandle>(null);
  const hasVault = getVaultSession() !== null;
  const [navHost, setNavHost] = useState(() => classifyUrl(url).host);
  const [pendingSave, setPendingSave] = useState<CapturedCredential | null>(null);
  const [fillMsg, setFillMsg] = useState('');
  const [verdict, setVerdict] = useState<ThreatVerdict | null>(null);
  const [threatDismissed, setThreatDismissed] = useState(false);

  const info = classifyUrl(finalUrl);
  const homograph = detectHomograph(info.host);
  const canFullPage = Platform.OS === 'android' && ALLOW_FULL_PAGE_WEBVIEW && info.kind !== 'invalid';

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
        if (!proxy || port <= 0) {
          throw new Error('Tor HTTP proxy unavailable');
        }
        await proxy.setProxy('127.0.0.1', port);
        if (active) {
          setProxyReady(true);
        }
      } catch {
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

  // Reputation check (relay-proxied Safe Browsing); fail-open, runs once per url.
  useEffect(() => {
    let live = true;
    const checker = getLinkChecker();
    if (!checker) return;
    void checker(url)
      .then(v => {
        if (live) setVerdict(v);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [url]);

  const close = (): void => {
    webProxy()?.clearProxy().catch(() => undefined);
    onClose();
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

  const handleLoadEnd = (e: {nativeEvent: {url?: string}}): void => {
    const host = classifyUrl(e.nativeEvent.url ?? finalUrl).host || navHost;
    setNavHost(host);
    tryAutofill(host);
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
    if (cred) setPendingSave(cred);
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
    <Modal visible animationType="slide" onRequestClose={close}>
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
        <View style={s.navSpacer} />
      </View>

      {/* Destination warning banner */}
      {info.kind === 'clearnet' && (
        <Text style={s.warnBanner}>Leaves Tor via an exit node{homograph.suspicious ? ' · ⚠ lookalike domain' : ''}</Text>
      )}
      {info.kind === 'onion' && <Text style={s.onionBanner}>Stays inside Tor (onion service)</Text>}

      {/* Body */}
      {mode === 'reader' ? (
        <ReaderBody state={reader} />
      ) : proxyReady ? (
        <RefWebView
          ref={webRef}
          source={{uri: finalUrl}}
          incognito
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
          originWhitelist={['https://*', 'http://*']}
          setSupportMultipleWindows={false}
          userAgent="Mozilla/5.0 (Windows NT 10.0; rv:128.0) Gecko/20100101 Firefox/128.0"
          onShouldStartLoadWithRequest={(req: {url: string}) => /^https?:\/\//i.test(req.url)}
          injectedJavaScript={CAPTURE_JS}
          onMessage={handleMessage}
          onLoadEnd={handleLoadEnd}
          style={s.webview}
        />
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

      {/* Action bar: fill a saved login, switch renderer (full page ⇄ reader), clearnet hand-off. */}
      <View style={s.actionBar}>
        {hasVault && mode === 'fullpage' && (
          <Pressable style={s.actionBtn} onPress={() => void handleFill()}>
            <Text style={s.actionText}>🔑 Fill</Text>
          </Pressable>
        )}
        {canFullPage && (
          <Pressable
            style={s.actionBtn}
            onPress={() => setMode(m => (m === 'reader' ? 'fullpage' : 'reader'))}>
            <Text style={s.actionText}>{mode === 'reader' ? '🌐 Full page' : '📄 Reader view'}</Text>
          </Pressable>
        )}
        <Pressable style={s.actionBtn} onPress={() => setConfirmExternal(true)}>
          <Text style={s.actionText}>Open in my browser ↗</Text>
        </Pressable>
      </View>

      {/* Offer to save a login captured from a submitted form. */}
      {pendingSave && (
        <Modal visible transparent animationType="fade" onRequestClose={() => setPendingSave(null)}>
          <View style={s.confirmBackdrop}>
            <View style={s.confirmCard}>
              <Text style={s.confirmTitle}>Save this login?</Text>
              <Text style={s.confirmBody}>
                Save the login for <Text style={s.confirmHost}>{pendingSave.host}</Text>
                {pendingSave.username ? ` (${pendingSave.username})` : ''} to your encrypted vault? It
                unlocks with your fingerprint and is wiped by the duress PIN.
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
        </Modal>
      )}

      {/* Clearnet hand-off: opening in the system browser leaves Tor. The warning names the
          IP-exposure consequence — vetting the page here does NOT make this open anonymous. */}
      {confirmExternal && (
        <Modal visible transparent animationType="fade" onRequestClose={() => setConfirmExternal(false)}>
          <View style={s.confirmBackdrop}>
            <View style={s.confirmCard}>
              <Text style={s.confirmTitle}>Open outside Tor?</Text>
              <Text style={s.confirmBody}>
                This opens in your normal browser, <Text style={s.confirmEmph}>outside Tor</Text>.{' '}
                <Text style={s.confirmHost}>{prettyDomain(finalUrl)}</Text> will see your real IP
                address and can link this visit to you — even though the page looked fine here.
                Checking a link for safety and hiding who you are are different things.
              </Text>
              <View style={s.confirmActions}>
                <Pressable style={s.confirmStay} onPress={() => setConfirmExternal(false)}>
                  <Text style={s.confirmStayText}>Stay in Tor</Text>
                </Pressable>
                <Pressable
                  style={s.confirmGo}
                  onPress={() => {
                    setConfirmExternal(false);
                    void Linking.openURL(finalUrl).catch(() => undefined);
                  }}>
                  <Text style={s.confirmGoText}>Open anyway ↗</Text>
                </Pressable>
              </View>
            </View>
          </View>
        </Modal>
      )}
      </View>
    </Modal>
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
  closeText: {color: colors.textSecondary, fontSize: typeScale.body},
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
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: colors.border,
  },
  actionText: {color: colors.textPrimary, fontSize: typeScale.caption, fontWeight: weight.semibold},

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
});
