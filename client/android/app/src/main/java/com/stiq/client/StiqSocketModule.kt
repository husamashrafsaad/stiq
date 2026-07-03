package com.stiq.client

import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.WritableNativeMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.io.BufferedInputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.InetSocketAddress
import java.net.Socket
import java.net.URI
import java.security.SecureRandom
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger

/**
 * StiqSocketModule — WebSocket tunnelled through Tor's SOCKS5 proxy (PLAN.md Step 5).
 *
 * JS contract (client/src/nostr/torSocket.ts):
 *   connect(url, socksHost, socksPort) → Promise<void>   resolves on open
 *   send(message)                       → Promise<void>
 *   close()                             → Promise<void>
 *
 * Emits "StiqSocket" events: {type:"open"} / {type:"message",data} / {type:"error",data} / {type:"close"}.
 *
 * IMPLEMENTATION NOTE — why a hand-rolled WebSocket and not OkHttp:
 *   OkHttp's WebSocket, when run over a Proxy.Type.SOCKS proxy to a .onion, completes the HTTP
 *   101 upgrade but then never surfaces a single data frame — its post-handshake read/write
 *   over the proxied onion socket is broken (verified on-device: app gets onOpen then 0 frames,
 *   while a raw java.net.Socket through the SAME Tor SOCKS port streams events fine). So we do
 *   the SOCKS5 CONNECT and the WebSocket framing by hand on a raw socket. The .onion hostname is
 *   sent to the proxy for remote resolution (SOCKS5 ATYP=domain) — never resolved locally, so no
 *   DNS leak.
 */
class StiqSocketModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    override fun getName(): String = "StiqSocket"

    private var socket: Socket? = null
    private var out: OutputStream? = null
    private val rng = SecureRandom()
    // Bumps on every connect()/close() so a stale reader thread can't emit after we move on.
    private val connId = AtomicInteger(0)
    private val writeLock = Any()

    // Per-connection single-thread writer. All frame masking + blocking socket writes run here
    // instead of on the shared NativeModules bridge thread, so a slow/backpressured Tor circuit
    // can't freeze every other native module call. Single-threaded ⇒ frames keep FIFO order per
    // connection (a WebSocket invariant). Guarded by writeLock alongside socket/out.
    private var writer: ExecutorService? = null

    @ReactMethod
    fun connect(url: String, socksHost: String, socksPort: Int, promise: Promise) {
        val id = connId.incrementAndGet()
        closeSocketQuietly()

        Thread {
            try {
                val uri = URI(url)
                val host = uri.host
                val port = if (uri.port > 0) uri.port else 80
                val path = if (uri.rawPath.isNullOrEmpty()) "/" else uri.rawPath

                // Raw TCP to the local Tor SOCKS port, then a manual SOCKS5 CONNECT to the onion.
                val s = Socket()
                s.connect(InetSocketAddress(socksHost, socksPort), 30_000)
                s.soTimeout = 0 // persistent WebSocket: block on read indefinitely
                val input = BufferedInputStream(s.getInputStream())
                val output = s.getOutputStream()

                socks5Connect(input, output, host, port)
                wsHandshake(input, output, host, port, path)

                if (connId.get() != id) { try { s.close() } catch (_: Exception) {}; return@Thread }
                synchronized(writeLock) {
                    socket = s
                    out = output
                    writer = Executors.newSingleThreadExecutor { r ->
                        Thread(r, "StiqSocket-write").apply { isDaemon = true }
                    }
                }
                emit("open", null)
                promise.resolve(null)

                readLoop(input, id)
            } catch (e: Exception) {
                if (connId.get() == id) {
                    emit("error", e.message ?: "connect failed")
                }
                try { promise.reject("WS_ERROR", e.message ?: "connect failed") } catch (_: Exception) {}
            }
        }.start()
    }

    @ReactMethod
    fun send(message: String, promise: Promise) {
        val id = connId.get()
        val exec: ExecutorService
        val o: OutputStream
        synchronized(writeLock) {
            val w = writer
            val cur = out
            if (w == null || cur == null) { promise.reject("WS_CLOSED", "socket not open"); return }
            exec = w
            o = cur
        }
        // Enqueue the mask+write on the per-connection writer thread (preserves frame order) and
        // resolve immediately. The blocking socket write no longer stalls the bridge thread; a
        // write failure surfaces through the existing error/close event path, exactly as a dead
        // socket already does — the JS side ignores the send() resolution and reacts to events.
        try {
            exec.execute {
                try {
                    writeFrame(o, 0x1, message.toByteArray(Charsets.UTF_8))
                } catch (e: Exception) {
                    if (connId.get() == id) {
                        emit("error", e.message ?: "send failed")
                        // We're ON the writer thread — tear the socket down directly rather than
                        // via closeSocketQuietly() (which would awaitTermination on ourselves).
                        synchronized(writeLock) {
                            try { socket?.close() } catch (_: Exception) {}
                            socket = null
                            out = null
                        }
                    }
                }
            }
            promise.resolve(null)
        } catch (e: Exception) {
            // Executor rejected (already shut down between the guard and here) → socket is gone.
            promise.reject("WS_CLOSED", e.message ?: "send failed")
        }
    }

    @ReactMethod
    fun close(promise: Promise) {
        connId.incrementAndGet()
        closeSocketQuietly()
        promise.resolve(null)
    }

    @ReactMethod fun addListener(@Suppress("UNUSED_PARAMETER") eventName: String) {}
    @ReactMethod fun removeListeners(@Suppress("UNUSED_PARAMETER") count: Int) {}

    // ── SOCKS5 + WebSocket handshake ─────────────────────────────────────────────────────────

    private fun socks5Connect(input: InputStream, output: OutputStream, host: String, port: Int) {
        output.write(byteArrayOf(0x05, 0x01, 0x00)) // VER, 1 method, NO-AUTH
        output.flush()
        val sel = readFully(input, 2)
        if (sel[0].toInt() != 0x05 || sel[1].toInt() != 0x00) throw Exception("SOCKS auth refused")

        val h = host.toByteArray(Charsets.US_ASCII)
        val req = ByteArray(4 + 1 + h.size + 2)
        req[0] = 0x05; req[1] = 0x01; req[2] = 0x00; req[3] = 0x03 // CONNECT, ATYP=domain
        req[4] = h.size.toByte()
        System.arraycopy(h, 0, req, 5, h.size)
        req[5 + h.size] = ((port shr 8) and 0xff).toByte()
        req[6 + h.size] = (port and 0xff).toByte()
        output.write(req); output.flush()

        val rep = readFully(input, 4) // VER, REP, RSV, ATYP
        if (rep[1].toInt() != 0x00) throw Exception("SOCKS connect failed rep=${rep[1].toInt()}")
        when (rep[3].toInt()) {
            0x01 -> readFully(input, 6)                              // IPv4 + port
            0x04 -> readFully(input, 18)                             // IPv6 + port
            0x03 -> { val l = readFully(input, 1)[0].toInt() and 0xff; readFully(input, l + 2) }
            else -> throw Exception("SOCKS bad ATYP")
        }
    }

    private fun wsHandshake(input: InputStream, output: OutputStream, host: String, port: Int, path: String) {
        val key = ByteArray(16).also { rng.nextBytes(it) }
        val keyB64 = android.util.Base64.encodeToString(key, android.util.Base64.NO_WRAP)
        val hostHeader = if (port == 80) host else "$host:$port"
        val req = "GET $path HTTP/1.1\r\n" +
            "Host: $hostHeader\r\n" +
            "Upgrade: websocket\r\n" +
            "Connection: Upgrade\r\n" +
            "Sec-WebSocket-Key: $keyB64\r\n" +
            "Sec-WebSocket-Version: 13\r\n\r\n"
        output.write(req.toByteArray(Charsets.US_ASCII)); output.flush()

        // Read response headers up to CRLFCRLF.
        val sb = StringBuilder()
        while (!sb.endsWith("\r\n\r\n")) {
            val b = input.read()
            if (b == -1) throw Exception("WS handshake EOF")
            sb.append(b.toChar())
        }
        val status = sb.lineSequence().firstOrNull() ?: ""
        if (!status.contains("101")) throw Exception("WS upgrade failed: $status")
    }

    // ── Frame I/O ────────────────────────────────────────────────────────────────────────────

    private fun readLoop(input: InputStream, id: Int) {
        val message = java.io.ByteArrayOutputStream()
        try {
            while (connId.get() == id) {
                val b0 = input.read()
                if (b0 == -1) break
                val opcode = b0 and 0x0F
                val fin = (b0 and 0x80) != 0
                val b1 = input.read()
                if (b1 == -1) break
                val masked = (b1 and 0x80) != 0
                var len = (b1 and 0x7F).toLong()
                if (len == 126L) {
                    val e = readFully(input, 2); len = ((e[0].toInt() and 0xff).toLong() shl 8) or (e[1].toInt() and 0xff).toLong()
                } else if (len == 127L) {
                    val e = readFully(input, 8); len = 0; for (i in 0 until 8) len = (len shl 8) or (e[i].toInt() and 0xff).toLong()
                }
                val mask = if (masked) readFully(input, 4) else null
                val payload = readFully(input, len.toInt())
                if (mask != null) for (i in payload.indices) payload[i] = (payload[i].toInt() xor mask[i % 4].toInt()).toByte()

                when (opcode) {
                    0x1, 0x0 -> {
                        message.write(payload)
                        if (fin) {
                            val text = message.toString("UTF-8")
                            message.reset()
                            if (connId.get() == id) emit("message", text)
                        }
                    }
                    0x9 -> writeFrame(out ?: break, 0xA, payload) // ping → pong
                    0x8 -> break                                  // close
                    // 0xA pong: ignore
                }
            }
        } catch (_: Exception) {
            // fall through to close
        }
        if (connId.get() == id) {
            emit("close", null)
            closeSocketQuietly()
        }
    }

    /** Write a client frame (always masked, single FIN frame). */
    private fun writeFrame(o: OutputStream, opcode: Int, payload: ByteArray) {
        synchronized(writeLock) {
            val header = java.io.ByteArrayOutputStream()
            header.write(0x80 or opcode)
            val len = payload.size
            when {
                len < 126 -> header.write(0x80 or len)
                len < 65536 -> { header.write(0x80 or 126); header.write((len shr 8) and 0xff); header.write(len and 0xff) }
                else -> { header.write(0x80 or 127); for (i in 7 downTo 0) header.write(((len.toLong() shr (8 * i)) and 0xff).toInt()) }
            }
            val mask = ByteArray(4).also { rng.nextBytes(it) }
            header.write(mask)
            val masked = ByteArray(len)
            for (i in 0 until len) masked[i] = (payload[i].toInt() xor mask[i % 4].toInt()).toByte()
            o.write(header.toByteArray())
            o.write(masked)
            o.flush()
        }
    }

    private fun readFully(input: InputStream, n: Int): ByteArray {
        val buf = ByteArray(n)
        var off = 0
        while (off < n) {
            val r = input.read(buf, off, n - off)
            if (r == -1) throw Exception("EOF")
            off += r
        }
        return buf
    }

    private fun closeSocketQuietly() {
        // Detach the writer under the lock, then drain it OUTSIDE the lock so queued frames
        // (masked + written on the writer thread, which also grabs writeLock) aren't lost and can't
        // deadlock against us. Only after the queue drains do we close the underlying socket.
        val w: ExecutorService?
        synchronized(writeLock) {
            w = writer
            writer = null
        }
        if (w != null) {
            w.shutdown() // no new frames accepted; already-queued frames still run
            try { w.awaitTermination(2, java.util.concurrent.TimeUnit.SECONDS) } catch (_: Exception) {}
        }
        synchronized(writeLock) {
            try { socket?.close() } catch (_: Exception) {}
            socket = null
            out = null
        }
    }

    private fun emit(type: String, data: String?) {
        val map = WritableNativeMap()
        map.putString("type", type)
        if (data != null) map.putString("data", data)
        reactContext
            .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
            .emit("StiqSocket", map)
    }
}
