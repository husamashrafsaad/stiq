package com.stiq.client

import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.ServiceConnection
import android.net.LocalSocket
import android.net.LocalSocketAddress
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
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
import java.io.BufferedReader
import java.io.File
import java.io.InputStreamReader
import java.io.PrintWriter
import java.io.OutputStreamWriter

/**
 * StiqTorModule — bundled Tor daemon + obfs4/Snowflake via IPtProxy 5.x (PLAN.md Step 4).
 *
 * Key layout (confirmed from logcat):
 *   TorService data dir : getDir("TorService", MODE_PRIVATE)  → app_TorService/
 *   torrc location      : app_TorService/torrc                 ← we write here
 *   Tor DataDirectory   : app_TorService/data/                 ← set in torrc
 *   Control socket      : app_TorService/data/ControlSocket    ← we connect here
 *   SOCKS port          : 9050                                 ← TorService default
 *
 * TorService can run in a separate process (different PID). Broadcast receivers and
 * LocalBinder don't work across processes, so we use the Tor control socket as the
 * single reliable status path. A global broadcast receiver is registered as a fast
 * path for same-process configurations.
 */
class StiqTorModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    override fun getName(): String = "StiqTor"

    // ── State ──────────────────────────────────────────────────────────────────────────────

    private var ptController: Controller? = null
    private var startPromise: Promise? = null
    private val fixedSocksPort = 9050
    private var lastSocksPort = fixedSocksPort
    private var receiverRegistered = false
    @Volatile private var controlSocketActive = false

    // ── Service connection (just to start TorService; status via control socket) ──────────

    private val serviceConnection = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName?, binder: IBinder?) {}
        override fun onServiceDisconnected(name: ComponentName?) {}
    }

    // ── Global broadcast receiver (fast path; may not fire if TorService is a separate proc) ─

    private val globalStatusReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            val status = intent?.getStringExtra(TorService.EXTRA_STATUS) ?: return
            handleBroadcastStatus(status)
        }
    }

    private fun handleBroadcastStatus(status: String) {
        when {
            status == TorService.STATUS_ON -> {
                // STATUS_ON fires when SOCKS is ready, which can be well before BOOTSTRAP=100.
                // Emitting 'connected' here causes the relay WebSocket to attempt the onion
                // before Tor has built circuits, hitting the 120-second timeout. The control
                // socket monitor already fires emitConnected() precisely at PROGRESS=100.
                emitBootstrapping(95, "Finalising…")
            }
            status == TorService.STATUS_STARTING -> emitBootstrapping(50, "Connecting…")
            status == TorService.STATUS_OFF || status == "STOPPING" -> emitStopped()
        }
    }

    // ── Tor control socket ─────────────────────────────────────────────────────────────────

    private fun startControlSocketMonitor(torDataDir: File) {
        if (controlSocketActive) return
        controlSocketActive = true

        Thread {
            val socketFile = File(torDataDir, "ControlSocket")
            val cookieFile = File(torDataDir, "control_auth_cookie")

            // Wait up to 45 s for TorService to create the socket.
            val deadline = System.currentTimeMillis() + 45_000
            while (!socketFile.exists() && System.currentTimeMillis() < deadline) {
                try { Thread.sleep(300) } catch (_: InterruptedException) { return@Thread }
            }

            if (!socketFile.exists() || !controlSocketActive) {
                controlSocketActive = false
                return@Thread
            }

            try {
                val localSock = LocalSocket()
                localSock.connect(
                    LocalSocketAddress(socketFile.absolutePath, LocalSocketAddress.Namespace.FILESYSTEM)
                )

                val out = PrintWriter(OutputStreamWriter(localSock.outputStream, Charsets.US_ASCII))
                val inBuf = BufferedReader(InputStreamReader(localSock.inputStream, Charsets.US_ASCII))

                fun cmd(line: String): List<String> {
                    out.print("$line\r\n"); out.flush()
                    val reply = mutableListOf<String>()
                    while (true) {
                        val l = inBuf.readLine() ?: break
                        reply.add(l)
                        if (l.length >= 4 && l[3] == ' ') break  // final reply line
                    }
                    return reply
                }

                // Try NULL auth, then cookie auth.
                var auth = cmd("AUTHENTICATE \"\"")
                if (auth.isEmpty() || !auth[0].startsWith("250")) {
                    if (cookieFile.exists()) {
                        val hex = cookieFile.readBytes().joinToString("") { "%02x".format(it) }
                        auth = cmd("AUTHENTICATE $hex")
                    }
                }
                if (auth.isEmpty() || !auth[0].startsWith("250")) {
                    localSock.close()
                    controlSocketActive = false
                    return@Thread
                }

                // Query actual SOCKS port (needed when SOCKSPort is "auto").
                val socksInfo = cmd("GETINFO net/listeners/socks")
                val socksPort = socksInfo
                    .firstOrNull { it.startsWith("250") }
                    ?.let { Regex(":(\\d+)").find(it)?.groupValues?.get(1)?.toIntOrNull() }
                    ?: lastSocksPort
                lastSocksPort = socksPort

                cmd("SETEVENTS STATUS_CLIENT")

                // Stream events until we see 100% or we're told to stop.
                while (controlSocketActive) {
                    val line = inBuf.readLine() ?: break
                    // 650 STATUS_CLIENT NOTICE BOOTSTRAP PROGRESS=100 TAG=done SUMMARY=Done
                    if (!line.contains("BOOTSTRAP") || !line.contains("PROGRESS=")) continue
                    val pct = Regex("PROGRESS=(\\d+)").find(line)?.groupValues?.get(1)?.toIntOrNull() ?: 0
                    val summary = Regex("SUMMARY=(.+)").find(line)?.groupValues?.get(1)?.trimEnd() ?: "Connecting"
                    if (pct >= 100) {
                        if (startPromise != null) {
                            emitConnected(lastSocksPort)
                            startPromise?.resolve(null)
                            startPromise = null
                        }
                        controlSocketActive = false
                        break
                    } else if (pct > 0) {
                        emitBootstrapping(pct, summary)
                    }
                }

                try { out.print("QUIT\r\n"); out.flush() } catch (_: Exception) {}
                try { localSock.close() } catch (_: Exception) {}
            } catch (_: Exception) {}

            controlSocketActive = false
        }.start()
    }

    // ── React methods ──────────────────────────────────────────────────────────────────────

    @ReactMethod
    fun startTor(config: ReadableMap, promise: Promise) {
        startPromise = promise
        emitStarting()

        // Stop any running pluggable transport before creating a new one — prevents a
        // port-conflict crash when startTor is called again without a prior stopTor.
        try {
            ptController?.stop(IPtProxy.Obfs4)
            ptController?.stop(IPtProxy.Snowflake)
            ptController?.stop(IPtProxy.Webtunnel)
        } catch (_: Exception) {}
        ptController = null

        Thread {
            try {
                val transport = config.getString("transport") ?: "obfs4"
                val requestedSocksPort = if (config.hasKey("socksPort")) config.getInt("socksPort") else 0
                val socksPort = if (requestedSocksPort > 0) requestedSocksPort else 9050
                lastSocksPort = socksPort

                // TorService reads its torrc from getDir("TorService", MODE_PRIVATE)/torrc.
                val torServiceDir = reactContext.getDir("TorService", Context.MODE_PRIVATE)
                val torDataDir = File(torServiceDir, "data").also { it.mkdirs() }
                val ptStateDir = File(reactContext.cacheDir, "pt").also { it.mkdirs() }

                val ptPort = startPt(transport, ptStateDir.absolutePath)

                val bridgeLines = config.getArray("bridgeLines")
                    ?: throw IllegalArgumentException("bridgeLines is required")
                val torrc = buildTorrc(transport, ptPort, torDataDir.absolutePath, bridgeLines)
                File(torServiceDir, "torrc").writeText(torrc)

                // Start monitoring the control socket BEFORE binding (it waits for the socket
                // file to appear, so the ordering doesn't matter).
                startControlSocketMonitor(torDataDir)

                val intent = Intent(reactContext, TorService::class.java)
                    .putExtra("org.torproject.android.intent.extra.PACKAGE_NAME", reactContext.packageName)
                    .putExtra("org.torproject.android.intent.extra.SERVICE_PACKAGE_NAME", reactContext.packageName)

                Handler(Looper.getMainLooper()).post {
                    // Register the global broadcast receiver as a fast path.
                    if (!receiverRegistered) {
                        try {
                            @Suppress("UnspecifiedRegisterReceiverFlag")
                            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                                reactContext.registerReceiver(
                                    globalStatusReceiver,
                                    IntentFilter(TorService.ACTION_STATUS),
                                    Context.RECEIVER_NOT_EXPORTED
                                )
                            } else {
                                reactContext.registerReceiver(
                                    globalStatusReceiver,
                                    IntentFilter(TorService.ACTION_STATUS)
                                )
                            }
                            receiverRegistered = true
                        } catch (_: Exception) {}
                    }

                    // Android 12+ blocks startService() when app is briefly in background.
                    // Swallow the exception; bindService(BIND_AUTO_CREATE) starts TorService anyway.
                    try { reactContext.startService(intent) } catch (_: Exception) {}

                    try {
                        reactContext.bindService(intent, serviceConnection, Context.BIND_AUTO_CREATE)
                    } catch (e: Exception) {
                        emitError("service bind failed: ${e.message}")
                        startPromise?.resolve(null)
                        startPromise = null
                    }
                }

            } catch (e: Throwable) {
                emitError(e.message ?: "startTor failed")
                promise.resolve(null)
                startPromise = null
            }
        }.start()
    }

    @ReactMethod
    fun stopTor(promise: Promise) {
        controlSocketActive = false
        if (receiverRegistered) {
            try { reactContext.unregisterReceiver(globalStatusReceiver) } catch (_: Exception) {}
            receiverRegistered = false
        }
        // Unbind first, then stop — order matters: stopService() without an active binding
        // can be a no-op if the service was only started via bindService().
        try { reactContext.unbindService(serviceConnection) } catch (_: Exception) {}
        try { reactContext.stopService(Intent(reactContext, TorService::class.java)) } catch (_: Exception) {}
        try {
            ptController?.stop(IPtProxy.Obfs4)
            ptController?.stop(IPtProxy.Snowflake)
            ptController?.stop(IPtProxy.Webtunnel)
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
            false, false, "ERR",
            object : OnTransportEvents {
                override fun connected(name: String?) {}
                override fun error(name: String?, error: java.lang.Exception?) {
                    emitError("IPtProxy error ($name): ${error?.message}")
                }
                override fun stopped(name: String?, error: java.lang.Exception?) {}
            }
        )
        ptController = ctrl
        val ptName = when (transport) {
            "snowflake" -> IPtProxy.Snowflake
            "webtunnel" -> IPtProxy.Webtunnel
            else -> IPtProxy.Obfs4
        }
        ctrl.start(ptName, null)
        val port = ctrl.port(ptName).toInt()
        check(port > 0) { "IPtProxy failed to start $transport (port=$port)" }
        return port
    }

    private fun buildTorrc(
        transport: String,
        ptPort: Int,
        dataDir: String,
        bridgeLines: ReadableArray,
    ): String = buildString {
        appendLine("DataDirectory $dataDir")
        appendLine("SOCKSPort 9050")
        appendLine("ClientTransportPlugin $transport socks5 127.0.0.1:$ptPort")
        appendLine("UseBridges 1")
        for (i in 0 until bridgeLines.size()) {
            appendLine("Bridge ${bridgeLines.getString(i)}")
        }
        // Disable conflux (multi-path circuit stitching) — causes circuit failures on
        // some Tor versions when connecting to onion services over bridge transports.
        appendLine("ConfluxEnabled 0")
        appendLine("Log notice stderr")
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
}
