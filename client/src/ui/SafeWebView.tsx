/**
 * SafeWebView — opens a URL in a sandboxed in-app browser.
 *
 * Security properties:
 *   - JavaScript disabled (no JS execution)
 *   - Third-party cookies disabled
 *   - Incognito mode (no session persistence)
 *   - Only http/https URLs are allowed
 *
 * The modal includes a close button and shows the domain in the nav bar so
 * the user always knows where they are.
 */
import React, {useState} from 'react';
import {
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
  ActivityIndicator,
} from 'react-native';
import {WebView} from 'react-native-webview';
import {colors, radius, space, type as typeScale, weight} from './theme';

export interface SafeWebViewProps {
  url: string;
  onClose: () => void;
}

function extractDomain(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url.slice(0, 40);
  }
}

export function SafeWebView({url, onClose}: SafeWebViewProps): React.JSX.Element {
  const [loading, setLoading] = useState(true);
  const domain = extractDomain(url);

  return (
    <Modal visible animationType="slide" onRequestClose={onClose}>
      <View style={s.container}>
        {/* Nav bar */}
        <View style={s.navBar}>
          <Pressable style={s.closeBtn} onPress={onClose} hitSlop={8}>
            <Text style={s.closeText}>✕</Text>
          </Pressable>
          <View style={s.domainPill}>
            <Text style={s.domainText} numberOfLines={1}>🔒 {domain}</Text>
          </View>
          <View style={s.navSpacer} />
        </View>

        {/* Web content */}
        <WebView
          source={{uri: url}}
          // ── Strict containerization (zero shared state with the app or host) ──
          incognito                          // no cookies/cache/history persisted to disk
          cacheEnabled={false}               // no HTTP cache reads/writes
          cacheMode="LOAD_NO_CACHE"          // Android: always hit network, never cache
          javaScriptEnabled={false}          // no script execution → no fingerprinting/exfil
          domStorageEnabled={false}          // no localStorage / sessionStorage / IndexedDB
          thirdPartyCookiesEnabled={false}   // no third-party cookies
          sharedCookiesEnabled={false}       // iOS: do not share the app's cookie store
          allowFileAccess={false}            // cannot read file:// from the host OS
          allowFileAccessFromFileURLs={false}
          allowUniversalAccessFromFileURLs={false}
          geolocationEnabled={false}
          mediaPlaybackRequiresUserAction
          originWhitelist={['https://*', 'http://*']} // block app/custom schemes
          setSupportMultipleWindows={false}  // no window.open popups escaping the silo
          onLoadStart={() => setLoading(true)}
          onLoadEnd={() => setLoading(false)}
          onShouldStartLoadWithRequest={(req: {url: string}) => /^https?:\/\//i.test(req.url)}
          style={s.webview}
        />

        {loading && (
          <View style={s.loadingOverlay}>
            <ActivityIndicator color={colors.accent} size="large" />
          </View>
        )}
      </View>
    </Modal>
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
  closeBtn: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeText: {color: colors.textSecondary, fontSize: typeScale.body},
  domainPill: {
    flex: 1,
    backgroundColor: colors.surfaceAlt,
    borderRadius: radius.pill,
    paddingHorizontal: space.md,
    paddingVertical: 5,
    alignItems: 'center',
  },
  domainText: {
    color: colors.textSecondary,
    fontSize: typeScale.caption,
    fontWeight: weight.medium,
  },
  navSpacer: {width: 32},
  webview: {flex: 1, backgroundColor: colors.bg},
  loadingOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.bg,
  },
});
