package com.stiq.client

import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.WritableNativeMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.net.InetSocketAddress
import java.net.Proxy
import java.util.concurrent.TimeUnit

/**
 * StiqSocketModule — WebSocket tunnelled through Tor's SOCKS5 proxy (PLAN.md Step 5).
 *
 * JS contract (client/src/nostr/torSocket.ts):
 *   connect(url, socksHost, socksPort) → Promise<void>   resolves on open
 *   send(message)                       → Promise<void>
 *   close()                             → Promise<void>
 *
 * Emits "StiqSocket" events:
 *   {type:"open"}
 *   {type:"message", data:"..."}
 *   {type:"error",   message:"..."}
 *   {type:"close"}
 *
 * Uses InetSocketAddress.createUnresolved so the .onion hostname is never resolved
 * locally — the SOCKS proxy (Tor) resolves it. This prevents DNS leaks.
 */
class StiqSocketModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    override fun getName(): String = "StiqSocket"

    private var ws: WebSocket? = null
    private var client: OkHttpClient? = null
    private var connectPromise: Promise? = null

    @ReactMethod
    fun connect(url: String, socksHost: String, socksPort: Int, promise: Promise) {
        android.util.Log.i("StiqSocket", "connect($url via $socksHost:$socksPort)")
        // Close any existing socket before opening a new one.
        ws?.close(1001, "reconnecting")
        client?.dispatcher?.executorService?.shutdown()
        ws = null
        client = null
        connectPromise = promise

        try {
            // createUnresolved: never do a local DNS lookup — Tor resolves the .onion address.
            val proxy = Proxy(Proxy.Type.SOCKS, InetSocketAddress.createUnresolved(socksHost, socksPort))
            val httpClient = OkHttpClient.Builder()
                .proxy(proxy)
                .connectTimeout(120, TimeUnit.SECONDS)
                .readTimeout(0, TimeUnit.SECONDS)   // no read timeout on a persistent WebSocket
                .writeTimeout(30, TimeUnit.SECONDS)
                .build()
            client = httpClient

            val request = Request.Builder().url(url).build()
            ws = httpClient.newWebSocket(request, object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    android.util.Log.i("StiqSocket", "onOpen ${response.code}")
                    emit("open", null)
                    connectPromise?.resolve(null)
                    connectPromise = null
                }

                override fun onMessage(webSocket: WebSocket, text: String) {
                    emit("message", text)
                }

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    val msg = t.message ?: "WebSocket error"
                    android.util.Log.e("StiqSocket", "onFailure code=${response?.code} msg=$msg", t)
                    emit("error", msg)
                    connectPromise?.reject("WS_ERROR", msg)
                    connectPromise = null
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                    emit("close", null)
                }
            })
        } catch (e: Exception) {
            val msg = e.message ?: "connect failed"
            connectPromise?.reject("WS_ERROR", msg)
            connectPromise = null
        }
    }

    @ReactMethod
    fun send(message: String, promise: Promise) {
        val ok = ws?.send(message) ?: false
        if (ok) promise.resolve(null) else promise.reject("WS_CLOSED", "socket not open")
    }

    @ReactMethod
    fun close(promise: Promise) {
        ws?.close(1000, "closed")
        ws = null
        client?.dispatcher?.executorService?.shutdown()
        client = null
        promise.resolve(null)
    }

    @ReactMethod fun addListener(@Suppress("UNUSED_PARAMETER") eventName: String) {}
    @ReactMethod fun removeListeners(@Suppress("UNUSED_PARAMETER") count: Int) {}

    private fun emit(type: String, data: String?) {
        val map = WritableNativeMap()
        map.putString("type", type)
        if (data != null) map.putString("data", data)
        reactContext
            .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
            .emit("StiqSocket", map)
    }
}
