package com.stiq.client

import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.ServiceConnection
import android.os.IBinder
import androidx.localbroadcastmanager.localbroadcastmanager.LocalBroadcastManager
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.WritableNativeMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import IPtProxy.IPtProxy
import org.torproject.jni.TorService
import java.io.File

/**
 * StiqTorModule — native React Native module that bootstraps a bundled Tor daemon with
 * obfs4 or Snowflake pluggable transports via IPtProxy 4.x (PLAN.md Step 4).
 *
 * JS contract (client/src/tor/nativeBackend.ts):
 *   startTor(config)  → Promise<void>
 *   stopTor()         → Promise<void>
 *   addListener / removeListeners  (NativeEventEmitter boilerplate)
 *
 * Emits "StiqTorStatus" events shaped as TorBackendEvent:
 *   {kind:"starting"}
 *   {kind:"bootstrapping", percent:10, summary:"..."}
 *   {kind:"connected", socks:{host:"127.0.0.1", port:<N>}}
 *   {kind:"error", message:"..."}
 *   {kind:"stopped"}
 *
 * Tor traffic flow:
 *   App WebSocket → Tor SOCKS → IPtProxy obfs4 → Bridge → Tor Network → .onion relay
 *
 * IPtProxy 4.x managed proxy mode: IPtProxy starts as an in-process SOCKS5 proxy. Tor is
 * configured with "ClientTransportPlugin obfs4 socks5 127.0.0.1:<pt-port>" — no exec binary.
 */
class StiqTorModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    override fun getName(): String = "StiqTor"

    // ── State ──────────────────────────────────────────────────────────────────────────────

    private var torService: TorService? = null
    private var startPromise: Promise? = null
    private var lastSocksPort = 9050

    // ── Tor service connection ─────────────────────────────────────────────────────────────

    private val serviceConnection = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName?, binder: IBinder?) {
            torService = (binder as? TorService.LocalBinder)?.service
        }
        override fun onServiceDisconnected(name: ComponentName?) {
            torService = null
        }
    }

    // ── Bootstrap event receiver ───────────────────────────────────────────────────────────

    // tor-android 0.4.8.x sends LocalBroadcasts with ACTION_STATUS carrying a string like:
    //   "Bootstrapped 10% (conn): Connecting"
    //   "Bootstrapped 100% (done): Done"
    //   "NOTICE:  Tor … ready."
    //   "ERR: …"
    private val statusReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            val status = intent?.getStringExtra(TorService.EXTRA_STATUS) ?: return
            handleBootstrapStatus(status)
        }
    }

    private fun handleBootstrapStatus(status: String) {
        when {
            // "Bootstrapped N% (tag): Summary string"
            status.contains("Bootstrapped", ignoreCase = true) -> {
                val pct = BOOTSTRAP_PCT.find(status)?.groupValues?.get(1)?.toIntOrNull() ?: 0
                val summary = status.substringAfter("): ").trim().ifEmpty { status }
                if (pct >= 100) {
                    emitConnected(lastSocksPort)
                    startPromise?.resolve(null)
                    startPromise = null
                } else {
                    emitBootstrapping(pct, summary)
                }
            }
            status.contains("ERR", ignoreCase = true) ||
            status.contains("error", ignoreCase = true) -> {
                emitError(status)
                startPromise?.resolve(null)
                startPromise = null
            }
        }
    }

    // ── React methods ──────────────────────────────────────────────────────────────────────

    @ReactMethod
    fun startTor(config: ReadableMap, promise: Promise) {
        startPromise = promise
        emitStarting()

        try {
            val transport = config.getString("transport") ?: "obfs4"
            val requestedSocksPort = if (config.hasKey("socksPort")) config.getInt("socksPort") else 0
            val socksPort = if (requestedSocksPort > 0) requestedSocksPort else 9050
            lastSocksPort = socksPort

            val dataDir = config.getString("dataDir")
                ?: (reactContext.filesDir.absolutePath + "/tor-data")
            val ptStateDir = reactContext.filesDir.absolutePath + "/pt-state"
            File(dataDir).mkdirs()
            File(ptStateDir).mkdirs()

            // 1. Start IPtProxy and get the local PT SOCKS5 port
            val ptPort: Int = when (transport) {
                "snowflake" -> startSnowflake(ptStateDir)
                else -> startObfs4(ptStateDir)
            }

            // 2. Build torrc with bridge lines from config
            val bridgeLines = config.getArray("bridgeLines")
                ?: throw IllegalArgumentException("bridgeLines is required")
            val torrc = buildTorrc(transport, ptPort, socksPort, dataDir, bridgeLines)

            // 3. Write torrc to app-private storage
            val torrcFile = File(dataDir, "torrc")
            torrcFile.writeText(torrc)

            // 4. Register broadcast receiver before starting TorService
            val filter = IntentFilter(TorService.ACTION_STATUS)
            LocalBroadcastManager.getInstance(reactContext)
                .registerReceiver(statusReceiver, filter)

            // 5. Start and bind to TorService with our custom torrc
            val intent = Intent(reactContext, TorService::class.java).apply {
                putExtra("torrc", torrcFile.absolutePath)
            }
            reactContext.startService(intent)
            reactContext.bindService(intent, serviceConnection, Context.BIND_AUTO_CREATE)

        } catch (e: Exception) {
            emitError(e.message ?: "startTor failed")
            promise.resolve(null)
            startPromise = null
        }
    }

    @ReactMethod
    fun stopTor(promise: Promise) {
        try {
            LocalBroadcastManager.getInstance(reactContext)
                .unregisterReceiver(statusReceiver)
            reactContext.unbindService(serviceConnection)
            torService = null
            IPtProxy.stopObfs4Proxy()
        } catch (_: Exception) {}
        emitStopped()
        promise.resolve(null)
    }

    // Required by NativeEventEmitter on Android — no-op stubs.
    @ReactMethod fun addListener(@Suppress("UNUSED_PARAMETER") eventName: String) {}
    @ReactMethod fun removeListeners(@Suppress("UNUSED_PARAMETER") count: Int) {}

    // ── Private helpers ────────────────────────────────────────────────────────────────────

    private fun startObfs4(stateDir: String): Int {
        // IPtProxy.startObfs4Proxy returns the port the PT SOCKS5 proxy listens on.
        // Tor then routes obfs4 traffic through this proxy instead of exec'ing a binary.
        val port = IPtProxy.startObfs4Proxy(stateDir, false, false, 0)
        check(port > 0) { "IPtProxy failed to start obfs4 (port=$port)" }
        return port.toInt()
    }

    private fun startSnowflake(stateDir: String): Int {
        // Snowflake parameters: broker URL, front domains, STUN server, log file, keepLocalAddresses, unsafe, port
        val port = IPtProxy.startSnowflake(
            "https://1098762253.rsc.cdn77.org/",  // broker
            "www.cdn77.com,www.phpmyadmin.net",    // front domains
            "stun:stun.l.google.com:19302",        // STUN
            null,                                   // log file (null = disabled)
            false,                                  // keepLocalAddresses
            false,                                  // unsafe logging
            0,                                      // port 0 = auto-assign
        )
        check(port > 0) { "IPtProxy failed to start snowflake (port=$port)" }
        return port.toInt()
    }

    private fun buildTorrc(
        transport: String,
        ptPort: Int,
        socksPort: Int,
        dataDir: String,
        bridgeLines: ReadableArray,
    ): String = buildString {
        appendLine("DataDirectory $dataDir")
        appendLine("SOCKSPort 127.0.0.1:$socksPort")
        // IPtProxy 4.x: use socks5 mode — no exec binary needed
        appendLine("ClientTransportPlugin $transport socks5 127.0.0.1:$ptPort")
        appendLine("UseBridges 1")
        for (i in 0 until bridgeLines.size()) {
            appendLine("Bridge ${bridgeLines.getString(i)}")
        }
        // Suppress log output to disk (PLAN.md §3.2)
        appendLine("Log err stderr")
        appendLine("SafeLogging 1")
    }

    // ── Event emitters ─────────────────────────────────────────────────────────────────────

    private fun emit(body: WritableNativeMap) {
        reactContext
            .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
            .emit("StiqTorStatus", body)
    }

    private fun emitStarting() =
        emit(WritableNativeMap().apply { putString("kind", "starting") })

    private fun emitBootstrapping(percent: Int, summary: String) =
        emit(WritableNativeMap().apply {
            putString("kind", "bootstrapping")
            putInt("percent", percent)
            putString("summary", summary)
        })

    private fun emitConnected(socksPort: Int) =
        emit(WritableNativeMap().apply {
            putString("kind", "connected")
            putMap("socks", WritableNativeMap().apply {
                putString("host", "127.0.0.1")
                putInt("port", socksPort)
            })
        })

    private fun emitError(message: String) =
        emit(WritableNativeMap().apply {
            putString("kind", "error")
            putString("message", message)
        })

    private fun emitStopped() =
        emit(WritableNativeMap().apply { putString("kind", "stopped") })

    companion object {
        private val BOOTSTRAP_PCT = Regex("""Bootstrapped\s+(\d+)%""", RegexOption.IGNORE_CASE)
    }
}
