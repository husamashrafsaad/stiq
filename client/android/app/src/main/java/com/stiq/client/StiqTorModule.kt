package com.stiq.client

import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.ServiceConnection
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import androidx.localbroadcastmanager.content.LocalBroadcastManager
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.WritableNativeMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import IPtProxy.Controller
import IPtProxy.IPtProxy
import IPtProxy.OnTransportEvents
import org.torproject.jni.TorService
import java.io.File

/**
 * StiqTorModule — bundled Tor daemon + obfs4/Snowflake via IPtProxy 5.x (PLAN.md Step 4).
 *
 * Dependencies (app/build.gradle):
 *   info.guardianproject:tor-android:0.4.8.22   (gpmaven)
 *   com.netzarchitekten:IPtProxy:5.5.0            (Maven Central)
 *   androidx.localbroadcastmanager:localbroadcastmanager:1.1.0 (Google)
 *
 * JS contract (client/src/tor/nativeBackend.ts):
 *   startTor(config)  → Promise<void>
 *   stopTor()         → Promise<void>
 *
 * Emits "StiqTorStatus" events:
 *   {kind:"starting"}
 *   {kind:"bootstrapping", percent:N, summary:"..."}
 *   {kind:"connected", socks:{host:"127.0.0.1", port:N}}
 *   {kind:"error", message:"..."}
 *   {kind:"stopped"}
 *
 * Flow:
 *   App WebSocket → Tor SOCKS → IPtProxy obfs4 (socks5 proxy) → Bridge → Tor Network → .onion
 *
 * IPtProxy 5.x uses Controller class; obfs4 starts as a local SOCKS5 proxy on an
 * auto-assigned port, then Tor is configured with
 * "ClientTransportPlugin obfs4 socks5 127.0.0.1:<port>" (no exec binary).
 */
class StiqTorModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    override fun getName(): String = "StiqTor"

    // ── State ──────────────────────────────────────────────────────────────────────────────

    private var torService: TorService? = null
    private var ptController: Controller? = null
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

    private val statusReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            val status = intent?.getStringExtra(TorService.EXTRA_STATUS) ?: return
            handleBootstrapStatus(status)
        }
    }

    private fun handleBootstrapStatus(status: String) {
        when {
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

        // Heavy I/O (PT binary init, torrc write) runs on a background thread.
        // bindService() and startForegroundService() must be called from the main thread,
        // so they are dispatched via Handler(mainLooper) after setup completes.
        Thread {
            try {
                val transport = config.getString("transport") ?: "obfs4"
                // Use 9150 to avoid colliding with a system Tor on 9050.
                val requestedSocksPort = if (config.hasKey("socksPort")) config.getInt("socksPort") else 0
                val socksPort = if (requestedSocksPort > 0) requestedSocksPort else 9150
                lastSocksPort = socksPort

                // Write torrc to the directory tor-android's TorService expects by default.
                val dataDir = config.getString("dataDir")
                    ?: (reactContext.filesDir.absolutePath + "/torproject/tor")
                val ptStateDir = reactContext.cacheDir.absolutePath + "/pt"
                File(dataDir).mkdirs()
                File(ptStateDir).mkdirs()

                // 1. Start IPtProxy transport and get its local SOCKS5 port
                val ptPort = startPt(transport, ptStateDir)

                // 2. Build and write torrc
                val bridgeLines = config.getArray("bridgeLines")
                    ?: throw IllegalArgumentException("bridgeLines is required")
                val torrc = buildTorrc(transport, ptPort, socksPort, dataDir, bridgeLines)
                File(dataDir, "torrc").writeText(torrc)

                // 3. Register receiver + bind service on the main thread.
                //    bindService() requires a thread with a Looper (main thread).
                //    We do NOT call startForegroundService() — that imposes a 5-second deadline
                //    for TorService to call startForeground(), which it misses on first run
                //    because it extracts Tor binaries from the APK (can take >5s).
                //    BIND_AUTO_CREATE starts the service implicitly; TorService calls
                //    startForeground() on its own schedule with no deadline.
                val intent = Intent(reactContext, TorService::class.java)
                    .putExtra("torrc", "$dataDir/torrc")

                Handler(Looper.getMainLooper()).post {
                    try {
                        LocalBroadcastManager.getInstance(reactContext)
                            .registerReceiver(statusReceiver, IntentFilter(TorService.ACTION_STATUS))
                        reactContext.bindService(intent, serviceConnection, Context.BIND_AUTO_CREATE)
                    } catch (e: Exception) {
                        emitError("service bind failed: ${e.message}")
                        startPromise?.resolve(null)
                        startPromise = null
                    }
                }

            } catch (e: Exception) {
                emitError(e.message ?: "startTor failed")
                promise.resolve(null)
                startPromise = null
            }
        }.start()
    }

    @ReactMethod
    fun stopTor(promise: Promise) {
        try {
            LocalBroadcastManager.getInstance(reactContext)
                .unregisterReceiver(statusReceiver)
            reactContext.unbindService(serviceConnection)
            torService = null
        } catch (_: Exception) {}
        try {
            ptController?.stop(IPtProxy.Obfs4)
            ptController?.stop(IPtProxy.Snowflake)
        } catch (_: Exception) {}
        ptController = null
        emitStopped()
        promise.resolve(null)
    }

    @ReactMethod fun addListener(@Suppress("UNUSED_PARAMETER") eventName: String) {}
    @ReactMethod fun removeListeners(@Suppress("UNUSED_PARAMETER") count: Int) {}

    // ── Private helpers ────────────────────────────────────────────────────────────────────

    private fun startPt(transport: String, stateDir: String): Int {
        val ctrl = Controller(
            stateDir,
            false,   // enableLogging — suppress to avoid writing PII
            false,   // unsafeLogging
            "ERR",   // logLevel — minimal
            object : OnTransportEvents {
                override fun connected(name: String?) {}
                override fun error(name: String?, error: java.lang.Exception?) {
                    emitError("IPtProxy error ($name): ${error?.message}")
                }
                override fun stopped(name: String?, error: java.lang.Exception?) {}
            }
        )
        ptController = ctrl

        // Start the transport; it assigns an ephemeral local port automatically.
        // null proxy = direct outbound (the bridge itself is the remote peer).
        val ptName = if (transport == "snowflake") IPtProxy.Snowflake else IPtProxy.Obfs4
        ctrl.start(ptName, null)

        // Port() returns the SOCKS5 port the PT is now listening on.
        val port = ctrl.port(ptName).toInt()
        check(port > 0) { "IPtProxy failed to start $transport (port=$port)" }
        return port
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
        // IPtProxy 5.x: socks5 proxy mode — no exec binary needed
        appendLine("ClientTransportPlugin $transport socks5 127.0.0.1:$ptPort")
        appendLine("UseBridges 1")
        for (i in 0 until bridgeLines.size()) {
            appendLine("Bridge ${bridgeLines.getString(i)}")
        }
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
