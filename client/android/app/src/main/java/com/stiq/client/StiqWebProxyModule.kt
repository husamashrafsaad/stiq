package com.stiq.client

import android.content.Intent
import android.net.Uri
import androidx.webkit.ProxyConfig
import androidx.webkit.ProxyController
import androidx.webkit.WebViewFeature
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

/**
 * StiqWebProxyModule — routes the (opt-in) full-page WebView through Tor's HTTPTunnelPort.
 *
 * Android's System WebView uses the OS network stack by default, which would leak the user's
 * real IP the instant a page (or any of its subresources) loads. This module points ALL
 * WebViews at the local Tor HTTP proxy via androidx.webkit ProxyController. Crucially the
 * ProxyConfig has NO `addDirect()` fallback: if the proxy is unreachable the request FAILS
 * rather than silently going clearnet — the same Tor-only posture as the rest of the app.
 *
 * setProxy/clearProxy are process-global; stiq only ever shows one WebView (SafeWebView),
 * which sets the proxy before mounting and clears it on close.
 */
class StiqWebProxyModule(reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    override fun getName(): String = "StiqWebProxy"

    @ReactMethod
    fun isSupported(promise: Promise) {
        promise.resolve(WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE))
    }

    @ReactMethod
    fun setProxy(host: String, port: Int, promise: Promise) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE)) {
            promise.reject("UNSUPPORTED", "WebView PROXY_OVERRIDE not supported on this device")
            return
        }
        if (port <= 0) {
            promise.reject("NO_PORT", "Tor HTTP tunnel port unknown")
            return
        }
        try {
            // Only a proxy rule — NO addDirect(), so nothing falls back to clearnet. Loopback
            // is excluded so the proxy connection itself isn't recursively proxied.
            val config = ProxyConfig.Builder()
                .addProxyRule("$host:$port")
                .addBypassRule("127.0.0.1")
                .addBypassRule("localhost")
                .build()
            ProxyController.getInstance().setProxyOverride(config, { it.run() }) {
                promise.resolve(true)
            }
        } catch (e: Exception) {
            promise.reject("PROXY_ERROR", e.message ?: "failed to set proxy")
        }
    }

    @ReactMethod
    fun clearProxy(promise: Promise) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE)) {
            promise.resolve(null)
            return
        }
        try {
            ProxyController.getInstance().clearProxyOverride({ it.run() }) {
                promise.resolve(null)
            }
        } catch (e: Exception) {
            promise.reject("PROXY_ERROR", e.message ?: "failed to clear proxy")
        }
    }

    /**
     * Whether an external app is installed (used to offer "Open in Tor Browser"). Requires the
     * target package to be declared in the manifest's <queries> block on Android 11+ (else the
     * package is invisible and this returns false even when installed).
     */
    @ReactMethod
    fun isAppInstalled(packageName: String, promise: Promise) {
        try {
            reactApplicationContext.packageManager.getPackageInfo(packageName, 0)
            promise.resolve(true)
        } catch (e: Exception) {
            promise.resolve(false)
        }
    }

    /**
     * Launch a URL in a specific external app via ACTION_VIEW + setPackage (empty package = let the
     * OS choose). Used for the Tor Browser hand-off. Rejects when no matching activity is found so
     * the JS layer can fall back (e.g. to the Play listing).
     */
    @ReactMethod
    fun openInApp(url: String, packageName: String, promise: Promise) {
        try {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url))
            if (packageName.isNotEmpty()) {
                intent.setPackage(packageName)
            }
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            reactApplicationContext.startActivity(intent)
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("NO_APP", e.message ?: "no app to handle the link")
        }
    }
}
