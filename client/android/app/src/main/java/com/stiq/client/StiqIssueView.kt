package com.stiq.client

import android.annotation.SuppressLint
import android.os.Build
import android.view.MotionEvent
import android.webkit.ConsoleMessage
import android.webkit.GeolocationPermissions
import android.webkit.JsResult
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.ServiceWorkerClient
import android.webkit.ServiceWorkerController
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebStorage
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.facebook.react.bridge.Arguments
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.events.RCTEventEmitter
import java.io.ByteArrayInputStream
import java.util.zip.ZipInputStream

/**
 * The hermetic issue viewer (NEWSSTAND_ARCHITECTURE.md §4).
 *
 * A raw WebView subclass — NOT react-native-webview — so issuer JS/WASM gets NO bridge to the app
 * (no ReactNativeWebView object, no addJavascriptInterface, no onMessage). "Nothing crosses out"
 * rests on THREE independent native controls, because Service Workers and WebRTC/WebSocket/
 * WebTransport each bypass the obvious ones:
 *   1. Loads fail closed: blockNetworkLoads(true) + shouldInterceptRequest serving ONLY from the
 *      verified bundle under a synthetic per-issue origin, returning an explicit blocked response
 *      (never null) for anything else.
 *   2. Service Worker path closed separately: a process-global ServiceWorkerClient returns blocked
 *      + CSP worker-src 'none'.
 *   3. UDP/bypass APIs removed at the JS surface (WebRTC + WebSocket + WebTransport + EventSource +
 *      sendBeacon), injected in every frame before content runs — WASM must traverse the same
 *      surface, so this covers WASM-initiated calls too.
 * CSP (incl. 'wasm-unsafe-eval' for WebAssembly) is belt, never the guarantee. The exit gesture is
 * detected natively (pull-down from the very top), so issuer code never participates.
 */
@SuppressLint("SetJavaScriptEnabled", "ViewConstructor")
class StiqIssueView(private val reactContext: ThemedReactContext) : WebView(reactContext) {

  private var issueId: String? = null
  private var entryName: String = "index.html"
  private var originHost: String = ""
  private var entries: Map<String, ByteArray> = emptyMap()
  /** "<issueId>|<entry>" of the load currently rendered — guards against reloading the same content. */
  private var loadedKey: String? = null
  private var pendingLoad = false

  private var touchStartY = 0f
  private var startedAtTop = false
  /** True once the document-start prologue is installed via WebViewCompat; else onPageStarted injects. */
  private var documentStartInstalled = false

  init {
    configureSettings()
    webViewClient = HermeticClient()
    webChromeClient = HermeticChrome()
    installServiceWorkerBlock()
    installDocumentStartHardening()
    setLayerType(LAYER_TYPE_HARDWARE, null)
  }

  @Suppress("DEPRECATION")
  private fun configureSettings() {
    settings.apply {
      javaScriptEnabled = true // pillar 5: total expressive freedom inside the silo
      domStorageEnabled = true // per-origin storage (isolated); wiped at close (ephemeral)
      databaseEnabled = false
      allowFileAccess = false
      allowContentAccess = false
      allowFileAccessFromFileURLs = false
      allowUniversalAccessFromFileURLs = false
      blockNetworkLoads = true // ← the fail-closed network wall (also covers network images)
      setGeolocationEnabled(false)
      mediaPlaybackRequiresUserGesture = true
      setSupportMultipleWindows(false)
      javaScriptCanOpenWindowsAutomatically = false
      cacheMode = WebSettings.LOAD_NO_CACHE
      mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
      // Pinned generic UA so every stiq issue viewer looks identical on the (blocked) wire.
      userAgentString = "Mozilla/5.0 (Windows NT 10.0; rv:128.0) Gecko/20100101 Firefox/128.0"
    }
    // Disable Google SafeBrowsing phone-home (guarded — WebSettings.setSafeBrowsingEnabled API 26+).
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      settings.safeBrowsingEnabled = false
    }
  }

  /** Block every Service Worker fetch process-globally — they bypass shouldInterceptRequest. */
  private fun installServiceWorkerBlock() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) return
    try {
      val swc = ServiceWorkerController.getInstance()
      swc.serviceWorkerWebSettings.apply {
        allowContentAccess = false
        allowFileAccess = false
        blockNetworkLoads = true
        cacheMode = WebSettings.LOAD_NO_CACHE
      }
      swc.setServiceWorkerClient(object : ServiceWorkerClient() {
        override fun shouldInterceptRequest(request: WebResourceRequest): WebResourceResponse = blockedResponse()
      })
    } catch (e: Exception) {
      // best effort — CSP worker-src 'none' is the belt
    }
  }

  /** Inject the API-removal hardening prologue in every frame BEFORE any page script runs. */
  private fun installDocumentStartHardening() {
    if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
      try {
        WebViewCompat.addDocumentStartJavaScript(this, HARDEN_JS, setOf("*"))
        documentStartInstalled = true
      } catch (e: Exception) {
        documentStartInstalled = false // onPageStarted fallback will inject (best-effort)
      }
    }
  }

  // ── Loading an issue ────────────────────────────────────────────────────────────────────────

  fun setIssue(id: String?) {
    issueId = id
    scheduleLoad()
  }

  fun setEntry(entry: String?) {
    entryName = entry?.takeIf { it.isNotBlank() } ?: "index.html"
    scheduleLoad()
  }

  /**
   * Defer the actual load to the end of the current prop batch (post) so it never fires mid-batch
   * with only one of {issueId, entry} set — RN does not guarantee prop-application order. Deduped so
   * setting both props schedules a single load.
   */
  private fun scheduleLoad() {
    if (pendingLoad) return
    pendingLoad = true
    post {
      pendingLoad = false
      doLoad()
    }
  }

  private fun doLoad() {
    val id = issueId ?: return
    val key = "$id|$entryName"
    if (key == loadedKey) return
    val plain = BundleVault.load(reactContext, id)
    if (plain == null) {
      emit("onError")
      return
    }
    val map = try {
      unzip(plain)
    } catch (e: Exception) {
      emit("onError")
      return
    }
    entries = map
    originHost = "${id.take(16)}.issue.stiq"
    loadedKey = key
    loadUrl("https://$originHost/$entryName")
  }

  /** Unzip into memory with a zip-bomb guard (decompressed-size + entry-count caps, §5). */
  private fun unzip(zip: ByteArray): Map<String, ByteArray> {
    val out = HashMap<String, ByteArray>()
    var totalOut = 0L
    var count = 0
    ZipInputStream(ByteArrayInputStream(zip)).use { zis ->
      var entry = zis.nextEntry
      val buf = ByteArray(64 * 1024)
      while (entry != null) {
        if (!entry.isDirectory) {
          if (++count > MAX_ENTRIES) throw IllegalStateException("too many entries")
          val bos = java.io.ByteArrayOutputStream()
          var n = zis.read(buf)
          while (n >= 0) {
            totalOut += n
            if (totalOut > MAX_DECOMPRESSED) throw IllegalStateException("decompressed too large")
            bos.write(buf, 0, n)
            n = zis.read(buf)
          }
          out[entry.name.removePrefix("/")] = bos.toByteArray()
        }
        zis.closeEntry()
        entry = zis.nextEntry
      }
    }
    return out
  }

  // ── The WebViewClient: serve locally, deny everything else ──────────────────────────────────

  private inner class HermeticClient : WebViewClient() {
    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse {
      val url = request.url
      if (!url.host.equals(originHost, ignoreCase = true) || url.scheme != "https") {
        return blockedResponse()
      }
      val path = (url.path ?: "/").removePrefix("/").ifEmpty { entryName }
      val bytes = entries[path]
      if (bytes == null) {
        // A bundle whose declared entry document is missing is broken — fail to onError rather than
        // render a blank "ready" page (a 403 on the main frame).
        if (path == entryName) emit("onError")
        return blockedResponse()
      }
      val mime = mimeFor(path)
      val headers = HashMap<String, String>()
      headers["X-Content-Type-Options"] = "nosniff"
      if (mime == "text/html") {
        headers["Content-Security-Policy"] = CSP
      }
      return WebResourceResponse(mime, "utf-8", 200, "OK", headers, ByteArrayInputStream(bytes))
    }

    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
      // Allow only in-origin navigation; deny intent:/tel:/mailto:/market:/external http, etc.
      return !request.url.host.equals(originHost, ignoreCase = true)
    }

    override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
      // Fallback hardening when document-start injection is unsupported OR threw (best-effort).
      if (!documentStartInstalled) {
        view.evaluateJavascript(HARDEN_JS, null)
      }
    }

    override fun onPageFinished(view: WebView, url: String?) {
      // Only report ready for the actual entry document — not for about:blank teardown or an
      // in-origin sub-navigation.
      if (url == "https://$originHost/$entryName") {
        emit("onReady")
      }
    }

    override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail?): Boolean {
      // Fail closed: a WASM/JS OOM or crash kills only this renderer — tear the view down cleanly
      // instead of crashing STIQ, and tell RN to close (§5).
      emit("onError")
      emit("onClose")
      return true
    }
  }

  // ── The WebChromeClient: swallow every content→app channel ───────────────────────────────────

  private inner class HermeticChrome : WebChromeClient() {
    override fun onConsoleMessage(message: ConsoleMessage?): Boolean = true // drop; never logcat
    override fun onJsAlert(v: WebView?, url: String?, msg: String?, r: JsResult?): Boolean {
      r?.cancel(); return true
    }
    override fun onJsConfirm(v: WebView?, url: String?, msg: String?, r: JsResult?): Boolean {
      r?.cancel(); return true
    }
    override fun onJsPrompt(v: WebView?, url: String?, msg: String?, def: String?, r: android.webkit.JsPromptResult?): Boolean {
      r?.cancel(); return true
    }
    override fun onCreateWindow(v: WebView?, isDialog: Boolean, isUserGesture: Boolean, resultMsg: android.os.Message?): Boolean = false
    override fun onPermissionRequest(request: PermissionRequest?) {
      request?.deny()
    }
    override fun onGeolocationPermissionsShowPrompt(origin: String?, callback: GeolocationPermissions.Callback?) {
      callback?.invoke(origin, false, false)
    }
    override fun onReceivedTitle(view: WebView?, title: String?) {
      // ignore page-supplied title (a content→app signal)
    }
    override fun onJsBeforeUnload(v: WebView?, url: String?, msg: String?, r: JsResult?): Boolean {
      r?.cancel(); return true
    }
  }

  // ── Native pull-down-from-top exit (§4.4) ────────────────────────────────────────────────────

  @SuppressLint("ClickableViewAccessibility")
  override fun onTouchEvent(event: MotionEvent): Boolean {
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        touchStartY = event.y
        startedAtTop = scrollY <= 0
      }
      MotionEvent.ACTION_UP -> {
        val dy = event.y - touchStartY
        if (startedAtTop && scrollY <= 0 && dy > commitPx()) {
          emit("onClose")
        }
      }
    }
    return super.onTouchEvent(event)
  }

  private fun commitPx(): Float = 140f * resources.displayMetrics.density

  // ── Teardown: wipe ephemeral per-origin storage (§4.3) ───────────────────────────────────────

  override fun onDetachedFromWindow() {
    try {
      loadUrl("about:blank")
      clearHistory()
      // Wipe ONLY this issue's origin storage (localStorage/IndexedDB) — NOT deleteAllData(), which
      // is process-global and would also clear the unrelated SafeWebView browser. CacheStorage was
      // removed at document-start (HARDEN_JS), so no per-origin cache dossier can exist.
      if (originHost.isNotEmpty()) {
        WebStorage.getInstance().deleteOrigin("https://$originHost")
      }
    } catch (e: Exception) {
      // best effort
    }
    entries = emptyMap()
    super.onDetachedFromWindow()
  }

  private fun emit(name: String) {
    // shouldInterceptRequest runs off the UI thread; marshal every event onto it. Guard against a
    // torn-down React context: getJSModule throws once the CatalystInstance is gone, and a queued
    // runnable can run after onDropViewInstance→destroy(), activity finish, or renderer death — which
    // would crash STIQ on the UI thread (audit M3). The try/catch closes the check→dispatch TOCTOU.
    post {
      try {
        if (reactContext.hasActiveReactInstance()) {
          reactContext.getJSModule(RCTEventEmitter::class.java).receiveEvent(id, name, Arguments.createMap())
        }
      } catch (e: Exception) {
        // context torn down between the liveness check and the dispatch — drop the event
      }
    }
  }

  companion object {
    /** CSP injected on every HTML response. 'wasm-unsafe-eval' enables WASM WITHOUT enabling JS eval. */
    const val CSP =
      "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; " +
        "style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; " +
        "media-src 'self' blob:; connect-src 'self'; worker-src 'none'; " +
        // frame-src/child-src 'none': no nested browsing contexts at all, so an issuer can't spawn a
        // child frame to reach a fresh RTCPeerConnection/WebSocket (audit M6). Belt to the JS getter
        // trap in HARDEN_JS, which covers JS-created about:blank frames CSP may not (audit S5).
        "frame-src 'none'; child-src 'none'; form-action 'none'; base-uri 'none'"

    /**
     * Every-frame API-removal prologue: WebRTC + WebSocket + WebTransport + EventSource + beacon +
     * CacheStorage. It scrubs the top window AND every child frame's window on ACCESS via any attach
     * path — the load-bearing control is a getter trap on HTMLIFrameElement.prototype.contentWindow/
     * contentDocument, so `f.contentWindow.RTCPeerConnection` scrubs `f` before the read regardless of
     * how `f` was inserted (appendChild/append/innerHTML/replaceChild/…). The node-insertion wrappers
     * (appendChild/insertBefore/replaceChild/append/prepend/before/after/replaceWith + a
     * querySelectorAll subtree sweep) are an eager belt. Combined with CSP `frame-src 'none'`, this
     * closes the create-child-frame-then-read bypass (arch doc §9.3). A WASM module hits the same
     * removed JS surface, so this covers WASM-initiated calls too. `caches` is removed so no
     * per-origin CacheStorage dossier can be written. Residual (accepted): `window.frames[i]` /
     * named-frame access that pure JS cannot fully close — CSP `frame-src 'none'` is the backstop.
     */
    const val HARDEN_JS =
      "(function(){try{" +
        "var names=['RTCPeerConnection','webkitRTCPeerConnection','mozRTCPeerConnection'," +
        "'RTCDataChannel','webkitRTCDataChannel','RTCSessionDescription','RTCIceCandidate'," +
        "'WebSocket','WebTransport','EventSource'];" +
        "function scrub(w){try{names.forEach(function(n){try{Object.defineProperty(w,n,{configurable:false," +
        "get:function(){return undefined;},set:function(){}});}catch(e){try{w[n]=undefined;}catch(_e){}}});" +
        "try{Object.defineProperty(w.navigator,'mediaDevices',{configurable:false,get:function(){return undefined;}});}catch(e){}" +
        "try{w.navigator.getUserMedia=undefined;}catch(e){}" +
        "try{w.navigator.webkitGetUserMedia=undefined;}catch(e){}" +
        "try{w.navigator.sendBeacon=function(){return false;};}catch(e){}" +
        "try{Object.defineProperty(w,'caches',{configurable:false,get:function(){return undefined;}});}catch(e){try{delete w.caches;}catch(_e){}}" +
        "}catch(e){}}" +
        "scrub(window);" +
        "try{var IF=window.HTMLIFrameElement&&HTMLIFrameElement.prototype;if(IF){" +
        "var cwd=Object.getOwnPropertyDescriptor(IF,'contentWindow');" +
        "if(cwd&&cwd.get){Object.defineProperty(IF,'contentWindow',{configurable:false,get:function(){var w=cwd.get.call(this);if(w){scrub(w);}return w;}});}" +
        "var cdd=Object.getOwnPropertyDescriptor(IF,'contentDocument');" +
        "if(cdd&&cdd.get){Object.defineProperty(IF,'contentDocument',{configurable:false,get:function(){var d=cdd.get.call(this);if(d&&d.defaultView){scrub(d.defaultView);}return d;}});}}}catch(e){}" +
        "function maybeScrub(node){try{if(node&&node.tagName==='IFRAME'&&node.contentWindow){scrub(node.contentWindow);}" +
        "if(node&&node.querySelectorAll){var fs=node.querySelectorAll('iframe');for(var i=0;i<fs.length;i++){if(fs[i].contentWindow){scrub(fs[i].contentWindow);}}}}catch(e){}}" +
        "try{var ap=Node.prototype.appendChild;Node.prototype.appendChild=function(n){var r=ap.call(this,n);maybeScrub(n);return r;};}catch(e){}" +
        "try{var ib=Node.prototype.insertBefore;Node.prototype.insertBefore=function(n,ref){var r=ib.call(this,n,ref);maybeScrub(n);return r;};}catch(e){}" +
        "try{var rc=Node.prototype.replaceChild;Node.prototype.replaceChild=function(n,old){var r=rc.call(this,n,old);maybeScrub(n);return r;};}catch(e){}" +
        "try{['append','prepend','before','after','replaceWith'].forEach(function(m){var o=Element.prototype[m];if(o){Element.prototype[m]=function(){var r=o.apply(this,arguments);for(var i=0;i<arguments.length;i++){maybeScrub(arguments[i]);}maybeScrub(this);return r;};}});}catch(e){}" +
        "}catch(e){}})();"

    private const val MAX_DECOMPRESSED = 64L * 1024 * 1024 // 64 MB uncompressed ceiling (zip-bomb guard)
    private const val MAX_ENTRIES = 4096

    fun blockedResponse(): WebResourceResponse =
      WebResourceResponse(
        "text/plain",
        "utf-8",
        403,
        "Blocked",
        mapOf("X-Content-Type-Options" to "nosniff"),
        ByteArrayInputStream(ByteArray(0)),
      )

    fun mimeFor(path: String): String {
      val p = path.lowercase()
      return when {
        p.endsWith(".html") || p.endsWith(".htm") -> "text/html"
        p.endsWith(".css") -> "text/css"
        p.endsWith(".js") || p.endsWith(".mjs") -> "text/javascript"
        p.endsWith(".wasm") -> "application/wasm"
        p.endsWith(".json") -> "application/json"
        p.endsWith(".svg") -> "image/svg+xml"
        p.endsWith(".png") -> "image/png"
        p.endsWith(".jpg") || p.endsWith(".jpeg") -> "image/jpeg"
        p.endsWith(".webp") -> "image/webp"
        p.endsWith(".gif") -> "image/gif"
        p.endsWith(".avif") -> "image/avif"
        p.endsWith(".woff2") -> "font/woff2"
        p.endsWith(".woff") -> "font/woff"
        p.endsWith(".ttf") -> "font/ttf"
        p.endsWith(".mp3") -> "audio/mpeg"
        p.endsWith(".mp4") -> "video/mp4"
        else -> "application/octet-stream"
      }
    }
  }
}
